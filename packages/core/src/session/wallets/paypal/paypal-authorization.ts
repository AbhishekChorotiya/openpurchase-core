// What the PayPal page hands back when the customer approves: the id of the order the controller created for its click.
// PayPal's `payerId` is not part of it (nothing reads it).

// SECURITY: wallet-returned data; the whole value travels as `Sensitive` and never reaches the merchant page.
export interface PaypalAuthorization {
  readonly orderId: string;
}
