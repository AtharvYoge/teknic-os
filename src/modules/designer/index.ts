export { layoutIssues, type LayoutIssue } from "./application/layout-checks";
export { BUILT_IN_TEMPLATES, builtInTemplate, type BuiltInTemplate } from "./application/templates";
export { captureDesignSnapshot } from "./application/snapshot";
export { createDesignerService, type DesignerHost, type DesignerService, type LoadedDesign } from "./application/designer-service";
export { loadBrandColours, loadDesignAssets, loadDesignJson, type DesignAsset } from "./data/design-repository";
export {
  CLASSIC_DESIGN,
  PLACEHOLDERS,
  checkDesign,
  designSchema,
  referencedAssets,
  resolveBrandTokens,
  type Design,
  type DesignCheck,
  type DesignDocumentType,
  type DesignIssue,
  type DesignLayout,
} from "./domain/design";
