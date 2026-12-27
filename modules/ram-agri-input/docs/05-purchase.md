# Purchase cases P01–P14

Saving a PO does not add stock or post accounts. Goods received is still later.
PO save creates the purchase order only. Stock in goes through `stock/stock.service.js`, and AP posts to the money ledger, when goods are received.
