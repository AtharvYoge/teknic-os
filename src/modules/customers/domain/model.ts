import { z } from "zod";
import type { GstStateCode } from "@/core/india";

/**
 * Current customer, and the snapshot a finalized document will freeze.
 *
 * `Customer` is whatever the tables hold today. Editing it changes the next document only.
 * `CustomerSnapshot` is a detached copy (schemaVersion 1). A document version will store that JSON
 * and render from it, never from these tables. Nothing here writes a document version.
 */

export interface CustomerAddressInput {
  line1: string;
  line2: string;
  line3: string;
  city: string;
  state: string;
  stateCode: string;
  pincode: string;
  country: string;
}

export interface CustomerInput {
  name: string;
  gstin: string;
  pan: string;
  udyamNumber: string;
  /** Foreign customers (schema 27): e.g. UAE "TRN". Printed only; never used in tax. */
  foreignTaxLabel: string;
  foreignTaxNumber: string;
  exportDestination: string;
  exportCurrencyNote: string;
  billingAddress: CustomerAddressInput;
  shippingSameAsBilling: boolean;
  shippingAddress: CustomerAddressInput;
  contactName: string;
  phone: string;
  email: string;
  aliases: readonly string[];
  notes: string;
}

/** Optional foreign/export details (schema 27). Printed on documents only; never used in tax. */
export interface CustomerForeign {
  /** e.g. "TRN" for the UAE. */
  taxLabel: string | null;
  taxNumber: string | null;
  /** Port of discharge / final destination. */
  destination: string | null;
  /** e.g. "Prices in INR; payable in AED". */
  currencyNote: string | null;
}

export interface CustomerAddress {
  /** Optional: a customer may be known only by state (and city). */
  line1: string | null;
  line2: string | null;
  line3: string | null;
  city: string | null;
  state: string;
  /** Optional since schema 27 (foreign addresses have none). */
  stateCode: GstStateCode | null;
  pincode: string | null;
  country: string;
}

export interface Customer {
  id: string;
  name: string;
  gstin: string | null;
  pan: string | null;
  udyamNumber: string | null;
  foreign: CustomerForeign | null;
  stateCode: GstStateCode | null;
  billingAddress: CustomerAddress | null;
  shippingSameAsBilling: boolean;
  shippingAddress: CustomerAddress | null;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  aliases: readonly string[];
  notes: string | null;
  isActive: boolean;
  /** Set while the customer is in Trash: hidden from lists and pickers, restorable. */
  trashedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** What still refers to a customer. Any of these blocks permanent deletion. */
export interface CustomerDependencies {
  /** Drafts, finalized and cancelled documents. */
  documents: number;
  /** Historical evidence explicitly linked to this customer. */
  evidence: number;
}

/** A customer in Trash, with what still refers to it. */
export interface TrashedCustomer {
  id: string;
  name: string;
  gstin: string | null;
  trashedAt: string;
  dependencies: CustomerDependencies;
}

/** A row in the customer list. Search returns this, not the full record. */
export interface CustomerListItem {
  id: string;
  name: string;
  gstin: string | null;
  stateCode: GstStateCode | null;
  billingState: string | null;
  isActive: boolean;
}

/** A possible duplicate shown before creating a customer. Never merged automatically. */
export interface CustomerNameMatch {
  id: string;
  name: string;
  gstin: string | null;
  /** Billing city, to tell two same-name customers apart. */
  city: string | null;
  isActive: boolean;
  /** The normalized names are identical, not merely similar. */
  exactName: boolean;
}

export interface CustomerAlias {
  text: string;
  normalized: string;
}

export interface CustomerContact {
  contactName: string | null;
  phone: string | null;
  email: string | null;
}

/** What validation produces. The service adds ids and the repository writes it. */
export interface NormalizedCustomer {
  name: string;
  nameNormalized: string;
  gstin: string | null;
  pan: string | null;
  udyamNumber: string | null;
  foreign: CustomerForeign | null;
  stateCode: GstStateCode | null;
  billingAddress: CustomerAddress | null;
  shippingSameAsBilling: boolean;
  shippingAddress: CustomerAddress | null;
  contact: CustomerContact | null;
  aliases: readonly CustomerAlias[];
  notes: string | null;
}

const foreignSchema = z.object({
  taxLabel: z.string().nullable(),
  taxNumber: z.string().nullable(),
  destination: z.string().nullable(),
  currencyNote: z.string().nullable(),
});

const addressSchema = z.object({
  line1: z.string().nullable(),
  line2: z.string().nullable(),
  line3: z.string().nullable(),
  city: z.string().nullable(),
  state: z.string(),
  stateCode: z.string().nullable(),
  pincode: z.string().nullable(),
  country: z.string(),
});

/** The JSON a finalized document version will store. Versioned so later fields can be added. */
export const customerSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  capturedAt: z.string(),
  customerId: z.string(),
  name: z.string(),
  gstin: z.string().nullable(),
  pan: z.string().nullable(),
  udyamNumber: z.string().nullable(),
  /** Added in schema 27; absent in older snapshots. */
  foreign: foreignSchema.nullable().optional(),
  stateCode: z.string().nullable(),
  billingAddress: addressSchema.nullable(),
  shippingAddress: addressSchema.nullable(),
  shippingSameAsBilling: z.boolean(),
  contactName: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
});

export type CustomerSnapshot = z.infer<typeof customerSnapshotSchema>;

export const EMPTY_ADDRESS: CustomerAddressInput = {
  line1: "",
  line2: "",
  line3: "",
  city: "",
  state: "",
  stateCode: "",
  pincode: "",
  country: "India",
};

export function emptyCustomerInput(): CustomerInput {
  return {
    name: "",
    gstin: "",
    pan: "",
    udyamNumber: "",
    foreignTaxLabel: "",
    foreignTaxNumber: "",
    exportDestination: "",
    exportCurrencyNote: "",
    billingAddress: { ...EMPTY_ADDRESS },
    shippingSameAsBilling: true,
    shippingAddress: { ...EMPTY_ADDRESS },
    contactName: "",
    phone: "",
    email: "",
    aliases: [],
    notes: "",
  };
}

function addressToInput(address: CustomerAddress | null): CustomerAddressInput {
  if (!address) return { ...EMPTY_ADDRESS };
  return {
    line1: address.line1 ?? "",
    line2: address.line2 ?? "",
    line3: address.line3 ?? "",
    city: address.city ?? "",
    state: address.state,
    stateCode: address.stateCode ?? "",
    pincode: address.pincode ?? "",
    country: address.country,
  };
}

export function customerToInput(customer: Customer): CustomerInput {
  return {
    name: customer.name,
    gstin: customer.gstin ?? "",
    pan: customer.pan ?? "",
    udyamNumber: customer.udyamNumber ?? "",
    foreignTaxLabel: customer.foreign?.taxLabel ?? "",
    foreignTaxNumber: customer.foreign?.taxNumber ?? "",
    exportDestination: customer.foreign?.destination ?? "",
    exportCurrencyNote: customer.foreign?.currencyNote ?? "",
    billingAddress: addressToInput(customer.billingAddress),
    shippingSameAsBilling: customer.shippingSameAsBilling,
    shippingAddress: addressToInput(customer.shippingAddress),
    contactName: customer.contactName ?? "",
    phone: customer.phone ?? "",
    email: customer.email ?? "",
    aliases: [...customer.aliases],
    notes: customer.notes ?? "",
  };
}

function copyAddress(address: CustomerAddress | null): CustomerAddress | null {
  return address ? { ...address } : null;
}

/**
 * Detached copy. When shipping matches billing, the snapshot still carries both addresses so a
 * document can print either one without reading the live row.
 */
export function toCustomerSnapshot(customer: Customer, capturedAt: string): CustomerSnapshot {
  const billingAddress = copyAddress(customer.billingAddress);
  const shippingAddress = customer.shippingSameAsBilling ? copyAddress(billingAddress) : copyAddress(customer.shippingAddress);
  return customerSnapshotSchema.parse({
    schemaVersion: 1,
    capturedAt,
    customerId: customer.id,
    name: customer.name,
    gstin: customer.gstin,
    pan: customer.pan,
    udyamNumber: customer.udyamNumber,
    foreign: customer.foreign ? { ...customer.foreign } : null,
    stateCode: customer.stateCode,
    billingAddress,
    shippingAddress,
    shippingSameAsBilling: customer.shippingSameAsBilling,
    contactName: customer.contactName,
    phone: customer.phone,
    email: customer.email,
  });
}

/** Audit payload for a create, edit, deactivation or reactivation. Alias text changes have their own actions. */
export function customerAuditValue(customer: Customer): {
  id: string;
  name: string;
  gstin: string | null;
  pan: string | null;
  udyamNumber: string | null;
  foreign: CustomerForeign | null;
  stateCode: string | null;
  billingAddress: CustomerAddress | null;
  shippingSameAsBilling: boolean;
  shippingAddress: CustomerAddress | null;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  aliases: readonly string[];
  notes: string | null;
  isActive: boolean;
} {
  return {
    id: customer.id,
    name: customer.name,
    gstin: customer.gstin,
    pan: customer.pan,
    udyamNumber: customer.udyamNumber,
    foreign: customer.foreign ? { ...customer.foreign } : null,
    stateCode: customer.stateCode,
    billingAddress: copyAddress(customer.billingAddress),
    shippingSameAsBilling: customer.shippingSameAsBilling,
    shippingAddress: copyAddress(customer.shippingAddress),
    contactName: customer.contactName,
    phone: customer.phone,
    email: customer.email,
    aliases: [...customer.aliases],
    notes: customer.notes,
    isActive: customer.isActive,
  };
}
