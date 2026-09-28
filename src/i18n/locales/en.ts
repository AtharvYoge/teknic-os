/**
 * English resources define the shape of every translation.
 * Marathi (mr.ts) is typed against this object, so a missing key is a compile error.
 */
export const en = {
  app: {
    name: "TEKNIC OS",
    tagline: "Business operating system",
  },

  common: {
    loading: "Loading…",
    retry: "Try again",
    comingSoon: "Coming soon",
    technicalDetails: "Technical details",
  },

  nav: {
    mainNavigation: "Main navigation",
    sectionWork: "Work",
    sectionRecords: "Records",
    sectionSystem: "System",
    dashboard: "Dashboard",
    copilot: "Teknic AI",
    customers: "Customers",
    products: "Machines & Products",
    quotations: "Quotations",
    proforma: "Proforma Invoices",
    invoices: "Tax Invoices",
    vault: "Document Vault",
    search: "Search",
    audit: "Audit Log",
    backup: "Backup",
    settings: "Settings",
  },

  topbar: {
    search: "Search customers, machines, documents…",
    language: "Language",
  },

  status: {
    databaseConnected: "Database connected",
    schemaVersion: "Schema v{{version}}",
    offlineReady: "Works offline",
    appVersion: "Version {{version}}",
  },

  dashboard: {
    title: "Dashboard",
    subtitle: "Start a document, continue a draft, or find something.",
    quickActions: "Create",
    newQuotation: "New Quotation",
    newProforma: "New Proforma Invoice",
    newInvoice: "New Tax Invoice",
    recentDocuments: "Recent documents",
    recentDocumentsEmpty: "Documents you create will appear here.",
    pendingDrafts: "Pending drafts",
    pendingDraftsEmpty: "No drafts waiting for review.",
    recentCustomers: "Recent customers",
    recentCustomersEmpty: "Customers you work with will appear here.",
    copilotTitle: "Teknic AI",
    copilotBody: "Describe the document you need in English or Marathi, and Teknic AI will prepare the draft for you to review.",
    copilotExample: "“Create a PI for Sample Customer for one NC Cutter.”",
    openCopilot: "Open Teknic AI",
  },

  modules: {
    plannedTitle: "This area is being built",
    plannedBody: "It will be available in an upcoming update. Everything already in TEKNIC OS keeps working meanwhile.",
    copilot: "Prepare and change documents by describing what you need.",
    customers: "Customer master: GSTIN, addresses, contacts and name variations.",
    products: "Machines and products with approved prices, HSN, GST rates and price history.",
    quotations: "Prepare, review, approve and finalize quotations.",
    proforma: "Proforma invoices with advances, converted from quotations.",
    invoices: "Tax invoices, converted from proforma invoices.",
    vault: "Every generated and imported document, searchable and linked.",
    search: "Find documents, customers, machines and past prices.",
    audit: "A record of every important change: who, what and when.",
    backup: "Automatic backups of the database and settings.",
  },

  settings: {
    title: "Settings",
    subtitle: "Preferences for this computer.",
    languageTitle: "Language",
    languageDescription: "Language used for menus and messages. Business documents keep their own language setting.",
    storageTitle: "Storage locations",
    storageDescription: "Where TEKNIC OS keeps company data. The same data is shared by everyone who uses TEKNIC OS on this computer.",
    storageRoot: "Data folder",
    storageDatabase: "Database file",
    storageDocuments: "Documents",
    storageOriginals: "Imported originals",
    storageGenerated: "Generated documents",
    storageBackups: "Backups",
    storageLogs: "Logs",
    storageRootSource: "Location chosen by",
    storageRootSources: {
      default: "Default",
      environment: "Environment variable",
      bootstrapFile: "Configuration file",
    },
    systemTitle: "System",
    appVersion: "Application version",
    schemaVersion: "Database schema version",
    databaseStatus: "Database status",
    databaseHealthy: "Healthy",
  },

  crash: {
    title: "This screen stopped working",
    body: "Your saved data is safe. Reload the screen to continue. If it happens again, contact support.",
    reload: "Reload",
    goToDashboard: "Go to dashboard",
  },

  startup: {
    loading: "Starting TEKNIC OS…",
    failedTitle: "TEKNIC OS could not start",
    logsHint: "Technical details have been written to the log file. Share it with support if the problem continues.",
  },

  errors: {
    unexpected: "Something went wrong. Please try again. If the problem continues, contact support.",
    validation: "Some information is missing or not valid. Please check the highlighted fields.",
    platformUnavailable: "TEKNIC OS must be opened from the desktop application.",
    storageUnavailable: "The TEKNIC OS data folder could not be prepared. Check that the configured location exists and is accessible.",
    duplicate: "This record already exists. Please choose a different value.",
    linkedRecord: "This record is linked to other records and cannot be changed this way.",
    requiredMissing: "A required value is missing.",
    invalidValue: "One of the values is not allowed.",
    databaseBusy: "The database is busy. Please wait a moment and try again.",
    databaseUnavailable: "The database could not be opened. Check that the data folder is available.",
    databaseFailure: "The database could not complete this action. Your data has not been changed.",
    migrationInvalid: "This version of TEKNIC OS has an internal setup problem. Please contact support.",
    migrationChecksum: "The database structure does not match this version of TEKNIC OS. Please contact support before continuing.",
    migrationNewerSchema: "This database was created by a newer version of TEKNIC OS. Please update the application.",
    migrationFailed: "The database could not be updated. No changes were made. Please contact support.",
    databaseLockTimeout: "The database did not respond in time. No changes were saved. Please try again; if it happens again, contact support.",
    transactionTimeout: "The action took too long and was cancelled. No changes were saved. Please try again.",
    databaseIntegrity: "The database failed its safety check, so TEKNIC OS did not open it. Do not delete any files. Please contact support.",
    backupFailed: "A safety backup could not be created before updating the database, so nothing was changed. Check free disk space and folder access, then restart.",
  },
};

export type TranslationResources = typeof en;
