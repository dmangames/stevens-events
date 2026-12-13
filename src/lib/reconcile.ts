import { prisma } from "@/lib/db";
import { stripe } from "@/lib/stripe";
import { fulfilPaidOrder } from "@/lib/orders";
import { sendConfirmationEmail, sendOrderNotice } from "@/lib/email";

/** Gives the money back for a payment that can't be honoured: the session was cancelled or is at its capacity limit. */
export async function refundRefusedPayment(orderId: string, paymentIntentId: string) {
  // The idempotency key means the webhook and the fallback below can't refund twice.
  await stripe().refunds.create({ payment_intent: paymentIntentId }, { idempotencyKey: `auto-refund-${orderId}` });
  const flipped = await prisma.order.updateMany({
    where: { id: orderId, status: { not: "REFUNDED" } },
    data: { status: "REFUNDED", stripePaymentIntentId: paymentIntentId },
  });
  if (!flipped.count) return;
  await prisma.auditLog.create({
    data: { action: "ORDER_AUTO_REFUNDED", entity: "Order", entityId: orderId, meta: { reason: "seats no longer available" } },
  });
  await sendOrderNotice(orderId, "Your payment was refunded", "Your payment arrived after your reservation expired and this time is no longer available, so we've refunded it to your original payment method.");
}

/**
 * Fallback for a late or missed webhook: ask Stripe directly whether this order's Checkout Session was paid.
 * Same checks as the webhook (session id and amount must match), and fulfilment is idempotent.
 */
export async function reconcileStripeOrder(orderId: string) {
  try {
    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order || order.status !== "PENDING" || order.paymentMethod !== "STRIPE" || !order.stripeSessionId) return;
    const cs = await stripe().checkout.sessions.retrieve(order.stripeSessionId);
    if (cs.payment_status !== "paid" || cs.amount_total !== order.totalCents) return;
    const pi = typeof cs.payment_intent === "string" ? cs.payment_intent : cs.payment_intent?.id;
    const result = await fulfilPaidOrder(order.id, { stripePaymentIntentId: pi });
    if (result === "paid") await sendConfirmationEmail(order.id);
    if (result === "needs-refund" && pi) await refundRefusedPayment(order.id, pi);
  } catch (e) {
    console.error("Stripe reconcile failed", orderId, e);
  }
}
