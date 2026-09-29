export { createProductService } from "./application/product-service";
export type { ProductClock, ProductService } from "./application/product-service";
export { createProductRepository } from "./data/product-repository";
export type { ProductRepository } from "./data/product-repository";
export { GST_RATES_BP, PRODUCT_UNITS } from "./domain/catalog";
export type { GstRateBp, ProductUnit } from "./domain/catalog";
export { ProductDuplicateError } from "./domain/errors";
export {
  emptyProductInput,
  productAuditValue,
  productSnapshotSchema,
  productToInput,
  toProductSnapshot,
} from "./domain/model";
export type { Product, ProductInput, ProductListItem, ProductPrice, ProductSnapshot } from "./domain/model";
export { ProductValidationError, parseProductInput } from "./domain/validation";
