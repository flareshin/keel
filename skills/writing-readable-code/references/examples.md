# Readable Code — before/after examples

Invented code from a small order-management service, written to show each rule's shape. "After" snippets are illustrative: not compiled.

## Contents
- K5.1 entry method mixes orchestration with detail
- K5.3 fallback chain nested five levels
- K5.4 / K5.8 one concept, many forms
- K5.5 name hides behavior
- K5.6 meaning in one file, literals everywhere else
- K5.8 "must stay in lockstep" comment
- K5.9 reset effect instead of remount (FE)
- K5.9 retry-safe write
- K5.10 one variable, three meanings
- K5.11 untyped API data in screens (FE)
- K5.12 swallowed errors
- K5.14 remove comments and verify the behavior
- K5.16 test names as spec

## K5.1 — entry method mixes orchestration with detail
```java
public Invoice createInvoice(OrderRequest request, String userId) {
    for (int attempt = 1; attempt <= 5; attempt++) {
        try {
            TransactionTemplate tpl = new TransactionTemplate(transactionManager);
            tpl.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
            return tpl.execute(status -> attemptCreateInvoice(request, userId));
        } catch (Exception e) {
            String msg = e.getMessage() != null ? e.getMessage().toLowerCase() : "";
            boolean isDuplicate = msg.contains("duplicate") || msg.contains("unique");
            ...
```
```java
public Invoice createInvoice(OrderRequest request, String userId) {
    return retryOnInvoiceNumberCollision(attempt ->
            inNewTransaction(() -> attemptCreateInvoice(request, userId, attempt)));
}
```
Switching collision detection from message matching to exception type is a **behavior change** and belongs in a separate commit (change shape rule).

## K5.3 — fallback chain nested five levels
"Where does the shipping address come from" (request → saved default → billing address) spread across nested if/else blocks becomes one named resolver:
```java
private Address resolveShippingAddress(OrderRequest request, Customer customer) {
    if (request.hasShippingAddress()) {
        return request.getShippingAddress();
    }
    return findDefaultShippingAddress(customer.getId())
            .orElseGet(customer::getBillingAddress);
}
```

## K5.4 / K5.8 — one concept, many forms
"Is this a wholesale customer" written as `customer.getTier() == 3` in one service, `WHOLESALE_TIER = 3` redefined locally in another, and `isBulkBuyer()` in a third. Pick one predicate (`Customer.isWholesale()`), name it in the glossary, and replace the copies.

## K5.5 — name hides behavior
`processActiveOrders(...)` reprioritizes orders **and** writes audit records: name it `reprioritizeActiveOrdersAndRecordChanges(...)`. `String result = prefix + ...` that builds an invoice title: name it `invoiceTitle`.

## K5.6 — meaning in one file, literals everywhere else
```java
int channel = 2;
if (request.getChannel() == 1) { channel = 1; }
String prefix = channel == 1 ? "WEB-" : "POS-";
```
The meaning of `1` and `2` lives in one resolver's constants while two other services keep their own `DEFAULT_CHANNEL = 2`. The fix is one enum (`SalesChannel.WEB`, `SalesChannel.STORE`) used everywhere.

## K5.8 — "must stay in lockstep" comment
```java
// This rounding must stay in lockstep with InvoiceService's: a mismatch makes the
// refund exceed the charged amount.
```
The constraint is real, but the only thing guarding it is the comment: extract the shared computation.

## K5.9 — reset effect instead of remount (FE)
A drawer runs one `useEffect([userId, open])` that calls 20 setters to reset state. Any new state that misses the list leaks the previous user's data. Remount instead:
```tsx
<UserDrawer key={userId} userId={userId} open={open} />
```

## K5.9 — retry-safe write
Before: two concurrent retries both see "absent" and both charge.
```java
if (!paymentRequests.existsByKey(key)) {
    gateway.charge(order.amount());
    paymentRequests.save(new PaymentRequest(key));
}
```
After: the unique constraint picks one winner; the loser replays, rejects or reports pending.
```java
try {
    paymentRequests.insertPending(key, payloadHash);
} catch (DuplicateKeyException duplicate) {
    return replayRejectMismatchOrReportPending(key, payloadHash);
}
paymentRequests.markSucceeded(key, gateway.charge(order.amount()));
```
The key is the client's `Idempotency-Key` or `charge:` plus the order id, never `UUID.randomUUID()` made inside the retry loop. Test the repeat (same key, same payload returns the first result), the mismatch (same key, other payload fails), the concurrent pair (one charge) and the halfway stop (a retry that finds a pending row left by a run that stopped after the claim gets "in progress" until the claim's lease expires, then the outcome is checked with the gateway before any new charge).

## K5.10 — one variable, three meanings
`accountId` starts as the request value, becomes the parent account, then the billing account; the reader tracks which one applies for 70 lines.
```java
final String billingAccountId = resolveBillingAccountId(request.getAccountId(), parentAccount);
```

## K5.11 — untyped API data in screens (FE)
```tsx
const list = JSON.parse(await UserApi.getUsers()) as any[];
const found = list.find((u: any) => u.user_id === userId);
```
Parse once in the API layer and return typed data (`User[]`, camelCase).

## K5.12 — swallowed errors
```tsx
try { printer.enqueue(label); } catch {}
return true;   // reports success even when printing failed
```
BE: `log.warn("lookup failed {}", e.getMessage())` drops the stack trace and every identifier; log `orderId` and pass `e`.

## K5.14 — remove comments and verify the behavior
- Remove narration such as `// Save the updated order`, change history, banners, internal-invariant explanations and TODOs even when they have a ticket. Put the meaning in names/types, the task in the tracker, and the history in the commit body.
- A comment says a missing key is allowed, but the implementation rejects it. Trace callers and the actual contract; write a failing test for the required behavior, then fix the executable branch. Editing that comment alone does not fix the bug.
- A comment says two databases disagree on escaping. That claim alone does not qualify for retention. Verify the deployed versions' documented behavior or a reproducible query, cite that evidence in the reading guide, and encode the supported behavior in code/tests. What code cannot express stays in the reading guide, not in a comment.
- Preserve a required copyright/license notice verbatim. Preserve a necessary shebang, encoding declaration or tool-consumed annotation in its required syntax; tool syntax is not permission to disable checks forbidden by another rule.
- `// skip index 0, it is the header row` above `rows.slice(1)` explains our own surprise. Deleting it alone leaves `slice(1)` unexplained; extract `dataRows(rows)` so the name carries it.
- `// do not reorder: the audit listener must run first` guards our own constraint. Offer a test that fails when the listener order changes, then delete the comment; if the owner declines, report the constraint open.
- For intentional error handling, use a name such as `deleteTemporaryFileIfPresent` and test the already-absent case. A why comment does not justify an empty catch.

## K5.16 — test names as spec
```java
@Test void createInvoice_retriesWithNewNumber_whenInvoiceNumberCollides()
@Test void createInvoice_failsAfterFiveCollisions()
@Test void createInvoice_throwsImmediately_whenErrorIsNotACollision()
@Test void createInvoice_usesParentAccount_forSubAccountOrders()
```
```java
assertEquals(order.subtotal() * VAT_RATE, invoice.vat());
assertEquals(1_200, invoice.vat());
```
The first assertion repeats the code's formula, so it stays green when `VAT_RATE` or the formula is wrong. The second states the requirement for a 12,000 subtotal at 10%.

```java
breaker.forceOpen(IP);
processor.process(IP);
verify(adapters, never()).getAdapter(any());
```
```java
lenient().when(connections.find(IP)).thenReturn(connection);
lenient().when(adapters.getAdapter(connection)).thenReturn(adapter);
breaker.forceOpen(IP);
processor.process(IP);
verify(adapters, never()).getAdapter(any());
```
The first test stays green with the open-breaker check deleted, because the unstubbed connection lookup returns null and the method stops there anyway. The second reaches the adapter once the check is gone, so it turns red. Its stubs are lenient because the check leaves them unused, which Mockito strict stubs report as a failure.
