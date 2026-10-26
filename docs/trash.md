# Trash: deleting permanently

Only the owner can delete from Trash.

## Documents

An issued document is never removed from the database. When you delete it permanently, it becomes a tombstone (a `trash_purged` row):

- It disappears from Trash and cannot be restored.
- Its PDFs are deleted.
- Its number, versions and audit history are kept.

## Customers

A customer is blocked from permanent deletion while either of these refers to it:

- a document that is still live or still in Trash, either as the buyer or as a revision's customer
- linked historical evidence

When a deletion is blocked, Trash names the blocking documents in English and Marathi. To unblock it, delete those documents permanently first, then delete the customer.

### Decision, 26 Oct 2026

Documents that were already deleted permanently (tombstones) no longer block a customer. Before this change, a customer whose documents had all been deleted permanently could never be deleted.

Those tombstones still hold a foreign key to the customer, and issued records are immutable, so the customer row cannot be removed. Instead the customer becomes a tombstone too:

- It is hidden from Trash and from every list for good.
- Its GSTIN and PAN are cleared, so the same customer can be added again.
- Its folders are removed.

A customer that nothing refers to at all is deleted outright, as before.

"Empty trash" plans every item before it deletes anything. So when a customer and its documents are in Trash together, the first run deletes the documents and the second run deletes the customer.
