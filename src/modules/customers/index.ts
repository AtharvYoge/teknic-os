export { createCustomerService } from "./application/customer-service";
export type { CustomerClock, CustomerService } from "./application/customer-service";
export { createCustomerRepository } from "./data/customer-repository";
export type { CustomerRepository } from "./data/customer-repository";
export { CustomerDuplicateError } from "./domain/errors";
export {
  customerAuditValue,
  customerSnapshotSchema,
  customerToInput,
  emptyCustomerInput,
  toCustomerSnapshot,
} from "./domain/model";
export type { Customer, CustomerInput, CustomerListItem, CustomerSnapshot } from "./domain/model";
export { CustomerValidationError, parseCustomerInput } from "./domain/validation";
