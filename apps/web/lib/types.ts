/** Response shapes the web app reads. The API's OpenAPI document is the source of truth. */
export type Role = 'owner' | 'manager' | 'accountant' | 'cashier';
export type PaymentMethod = 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CREDIT';
export type SettlementMethod = 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY';

export interface Page<T> {
  items: T[];
  page: { limit: number; offset: number; total: number };
}

export interface User {
  /** Someone else chose the password and the person has not replaced it yet. */
  awaitingSetup: boolean;
  /** A one-time code is asked for after the password. */
  secondFactor: boolean;
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: Role;
  active: boolean;
  version: number;
  createdAt: string;
}

export interface Category {
  id: string;
  name: string;
  type: 'ELECTRONICS' | 'STATIONERY';
  version: number;
}
export interface SubCategory {
  id: string;
  categoryId: string;
  name: string;
  version: number;
}
export interface Brand {
  id: string;
  name: string;
  country: string | null;
  version: number;
}

export interface Product {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  description: string | null;
  categoryId: string;
  subCategoryId: string | null;
  brandId: string | null;
  unitOfMeasure: string;
  sellingPriceMinor: number;
  minSellingPriceMinor: number | null;
  currentStock: number;
  /** The three about cost are empty for a cashier. */
  stockValueMinor: number | null;
  wacMinor: number | null;
  negativeMargin: boolean | null;
  reorderPoint: number;
  reorderQty: number;
  status: 'ACTIVE' | 'DISCONTINUED';
  lastSoldAt: string | null;
  lastRestockedAt: string | null;
  version: number;
}

export interface StockMovement {
  id: string;
  movementType: string;
  quantity: number;
  valueDeltaMinor: number;
  stockBefore: number;
  stockAfter: number;
  referenceType: string | null;
  createdAt: string;
}

export interface Customer {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  type: 'RETAIL' | 'WHOLESALE' | 'INSTITUTIONAL';
  creditLimitMinor: number;
  outstandingMinor: number;
  notes: string | null;
  version: number;
}

export interface Supplier {
  id: string;
  name: string;
  contactPerson: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  paymentTermsDays: number;
  payableMinor: number;
  notes: string | null;
  version: number;
}

export interface SaleItem {
  id: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPriceMinor: number;
  discountMinor: number;
  lineTotalMinor: number;
}

export interface Sale {
  id: string;
  number: string;
  customerId: string | null;
  saleDate: string;
  status: 'COMPLETED' | 'VOIDED';
  subtotalMinor: number;
  discountMinor: number;
  totalMinor: number;
  /** Both empty for a cashier. */
  cogsMinor: number | null;
  grossProfitMinor: number | null;
  paymentMethod: PaymentMethod;
  amountPaidMinor: number;
  changeGivenMinor: number;
  outstandingMinor: number;
  items: SaleItem[];
  notes: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  version: number;
}

export interface PurchaseItem {
  id: string;
  productId: string;
  productName: string;
  orderedQty: number;
  receivedQty: number;
  unitCostMinor: number;
}
export interface Purchase {
  id: string;
  number: string;
  supplierId: string;
  status: string;
  orderDate: string;
  expectedDate: string | null;
  receivedDate: string | null;
  totalMinor: number;
  receivedValueMinor: number;
  paidMinor: number;
  payableMinor: number;
  paymentStatus: string;
  items: PurchaseItem[];
  notes: string | null;
  version: number;
}

export interface Alert {
  type: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  productId: string | null;
  title: string;
  message: string;
  valueMinor: number | null;
}

/** The signed-in person, with what they have to do before the rest of the application opens. */
export interface Me extends User {
  sessionEndsAt: string;
  /** Whether cost prices and profit are filled in for this person. */
  seesCosts: boolean;
  mustDo: 'change-password' | 'set-up-codes' | null;
}

export interface CashCount {
  id: string;
  number: string;
  countedMinor: number;
  /** These three are empty for a cashier. */
  expectedMinor: number | null;
  differenceMinor: number | null;
  status: 'BALANCED' | 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'REPLACED' | null;
  notes: string | null;
  countedBy: { id: string; name: string };
  decisionNote: string | null;
  createdAt: string;
}

export interface Approval {
  id: string;
  kind: 'SALE_DISCOUNT' | 'SALE_RETURN' | 'SALE_VOID' | 'EXPENSE_VOID';
  subjectId: string | null;
  amountMinor: number;
  summary: string;
  reason: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'USED' | 'EXPIRED';
  requestedBy: { id: string; name: string };
  createdAt: string;
  decidedAt: string | null;
  decisionNote: string | null;
  goodUntil: string | null;
}

export interface SecondFactor {
  on: boolean;
  since: string | null;
  recoveryCodesLeft: number;
}

export interface Session {
  id: string;
  startedAt: string;
  lastUsedAt: string;
  endsAt: string;
  till: boolean;
  method: 'password' | 'password and code' | 'single sign-on';
  address: string | null;
  device: string | null;
  current: boolean;
}

export interface Notification {
  id: string;
  kind:
    | 'LOW_STOCK'
    | 'OUT_OF_STOCK'
    | 'YEAR_CLOSED'
    | 'ACCOUNT_LOCKED'
    | 'APPROVAL_NEEDED'
    | 'APPROVAL_DECIDED';
  title: string;
  body: string;
  link: string;
  read: boolean;
  createdAt: string;
}

export interface Damage {
  id: string;
  number: string;
  productId: string;
  kind: 'DAMAGE' | 'WRITE_OFF';
  quantity: number;
  cause: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  lossMinor: number | null;
  decisionNote: string | null;
  createdAt: string;
}

export interface AuditItem {
  productId: string;
  productName: string;
  systemQty: number | null;
  physicalQty: number | null;
  variance: number | null;
  adjustmentValueMinor: number | null;
}
export interface StockAudit {
  id: string;
  number: string;
  status: 'IN_PROGRESS' | 'PENDING_APPROVAL' | 'APPROVED' | 'CANCELLED';
  notes: string | null;
  items?: AuditItem[];
  shortageUnits: number;
  overageUnits: number;
  createdAt: string;
}

export interface Kpis {
  revenueMinor: number;
  cogsMinor: number;
  grossProfitMinor: number;
  grossMarginPct: number | null;
  expensesMinor: number;
  netProfitMinor: number;
}
export interface Dashboard {
  asOf: string;
  today: Kpis & { transactions: number; averageTransactionMinor: number };
  monthToDate: Kpis;
  inventory: {
    totalValueMinor: number;
    skus: number;
    outOfStock: number;
    lowStock: number;
    negativeMargin: number;
    deadStock: number;
    deadStockValueMinor: number;
  };
  cash: {
    cashInHandMinor: number;
    cashInBankMinor: number;
    receivablesMinor: number;
    payablesMinor: number;
    workingCapitalMinor: number;
  };
  revenue30Days: {
    date: string;
    revenueMinor: number;
    cogsMinor: number;
    grossProfitMinor: number;
  }[];
  topProducts: {
    productId: string;
    name: string;
    unitsSold: number;
    revenueMinor: number;
    grossProfitMinor: number;
  }[];
}

export interface Account {
  code: string;
  name: string;
  type: string;
  normalBalance: 'DEBIT' | 'CREDIT';
  parentCode: string | null;
  balanceMinor: number;
}
export interface JournalEntry {
  id: string;
  entryNumber: string;
  entryDate: string;
  description: string;
  referenceType: string | null;
  status: 'POSTED' | 'VOIDED';
  totalMinor: number;
  lines: { accountCode: string; accountName: string; debitMinor: number; creditMinor: number }[];
}
export interface Expense {
  id: string;
  number: string;
  accountCode: string;
  description: string;
  amountMinor: number;
  paymentMethod: SettlementMethod;
  expenseDate: string;
  vendor: string | null;
  receiptNumber: string | null;
  voided: boolean;
  voidReason: string | null;
}
export interface StatementLine {
  code: string;
  name: string;
  amountMinor: number;
}
export interface TrialBalance {
  from: string;
  to: string;
  accounts: {
    code: string;
    name: string;
    openingMinor: number;
    debitMinor: number;
    creditMinor: number;
    closingMinor: number;
  }[];
  totalDebitMinor: number;
  totalCreditMinor: number;
  balanced: boolean;
}
export interface ProfitLoss {
  from: string;
  to: string;
  revenue: StatementLine[];
  netRevenueMinor: number;
  cogs: StatementLine[];
  totalCogsMinor: number;
  grossProfitMinor: number;
  grossMarginPct: number | null;
  expenses: StatementLine[];
  totalExpensesMinor: number;
  netProfitMinor: number;
  netMarginPct: number | null;
}
export interface BalanceSheet {
  asOf: string;
  assets: StatementLine[];
  totalAssetsMinor: number;
  liabilities: StatementLine[];
  totalLiabilitiesMinor: number;
  equity: StatementLine[];
  totalEquityMinor: number;
  balanced: boolean;
}
export interface InventoryValuation {
  products: {
    productId: string;
    sku: string;
    name: string;
    stock: number;
    valueMinor: number;
    wacMinor: number | null;
  }[];
  totalValueMinor: number;
  inventoryAccountMinor: number;
  reconciled: boolean;
}

// ---- analytics, forecasting, returns, import ----

export type Movement = 'FAST' | 'NORMAL' | 'SLOW' | 'DEAD';
export type StockFlag = 'OUT_OF_STOCK' | 'LOW_STOCK' | 'NEGATIVE_MARGIN';
export type ProfitabilityBy = 'category' | 'sub-category' | 'brand' | 'product';

export interface ProductHealth {
  id: string;
  sku: string;
  name: string;
  category: string;
  brand: string | null;
  currentStock: number;
  reorderPoint: number;
  averageCostMinor: number;
  sellingPriceMinor: number;
  marginPct: number | null;
  stockValueMinor: number;
  unitsSold30: number;
  velocityPerDay: number;
  daysOfStock: number | null;
  movement: Movement;
  outOfStock: boolean;
  lowStock: boolean;
  negativeMargin: boolean;
  lastSoldAt: string | null;
}

export interface ProductAnalytics {
  productId: string;
  name: string;
  velocityPerDay: number;
  unitsSold30: number;
  daysOfStock: number | null;
  marginPct: number | null;
  daysInventoryOutstanding: number | null;
  gmroi: number | null;
  stockCoverageDays: number | null;
  capitalLockedMinor: number;
  last30Days: { date: string; units: number }[];
}

export interface InventoryAnalytics {
  asOf: string;
  windowDays: number;
  cogsMinor: number;
  grossProfitMinor: number;
  openingValueMinor: number;
  closingValueMinor: number;
  averageValueMinor: number;
  turnover: number | null;
  daysInventoryOutstanding: number | null;
  gmroi: number | null;
  sellThroughPct: number | null;
  unitsSold: number;
  unitsReceived: number;
  deadStockValueMinor: number;
  shrinkagePct: number | null;
  aging: { bucket: '0-30' | '31-60' | '61-90' | '90+'; products: number; valueMinor: number }[];
  deadStock: {
    productId: string;
    name: string;
    stock: number;
    daysSinceLastSale: number;
    capitalLockedMinor: number;
  }[];
}

export interface Profitability {
  by: ProfitabilityBy;
  from: string;
  to: string;
  rows: {
    key: string;
    name: string;
    unitsSold: number;
    revenueMinor: number;
    cogsMinor: number;
    grossProfitMinor: number;
    marginPct: number | null;
  }[];
}

export interface CashflowAnalytics {
  weeks: {
    weekStart: string;
    inflowMinor: number;
    outflowMinor: number;
    netMinor: number;
    endingCashMinor: number;
  }[];
  payablesAging: { bucket: string; amountMinor: number; count: number }[];
  receivablesAging: { bucket: string; amountMinor: number; count: number }[];
}

export interface Trajectory {
  months: {
    month: string;
    revenueMinor: number;
    cogsMinor: number;
    grossProfitMinor: number;
    grossMarginPct: number | null;
    expensesMinor: number;
    expenseRatioPct: number | null;
    netProfitMinor: number;
    endingCashMinor: number;
    inventoryValueMinor: number;
  }[];
}

export interface CashFlowStatement {
  from: string;
  to: string;
  openingCashMinor: number;
  receipts: { label: string; amountMinor: number }[];
  payments: { label: string; amountMinor: number }[];
  totalReceiptsMinor: number;
  totalPaymentsMinor: number;
  netChangeMinor: number;
  closingCashMinor: number;
  reconciled: boolean;
}

export interface ReorderForecast {
  asOf: string;
  leadTimeDays: number;
  note: string;
  rows: {
    productId: string;
    sku: string;
    name: string;
    currentStock: number;
    reorderPoint: number;
    velocityPerDay: number;
    daysUntilStockout: number | null;
    stockoutDate: string | null;
    reorderByDate: string | null;
    urgencyScore: number;
  }[];
}

export interface DeadStockForecast {
  asOf: string;
  note: string;
  rows: {
    productId: string;
    sku: string;
    name: string;
    currentStock: number;
    daysSinceLastSale: number;
    capitalLockedMinor: number;
    riskScore: number;
  }[];
}

export interface SalesForecast {
  asOf: string;
  note: string;
  rows: {
    productId: string;
    sku: string;
    name: string;
    currentStock: number;
    unitsSold30: number;
    predictedUnits30: number;
    predictedRevenueMinor: number;
    predictedEndStock: number;
  }[];
}

export interface PurchaseSuggestions {
  asOf: string;
  note: string;
  suppliers: {
    supplierId: string | null;
    supplierName: string;
    totalMinor: number;
    lines: {
      productId: string;
      name: string;
      currentStock: number;
      suggestedQty: number;
      unitCostMinor: number;
      lineTotalMinor: number;
    }[];
  }[];
}

export interface SaleReturn {
  id: string;
  number: string;
  saleId: string;
  reason: string;
  refundMinor: number;
  appliedToReceivableMinor: number;
  cashRefundMinor: number;
  refundMethod: SettlementMethod | null;
  createdAt: string;
}

export interface PurchaseReturn {
  id: string;
  number: string;
  purchaseId: string;
  reason: string;
  valueMinor: number;
  creditAppliedMinor: number;
  refundMinor: number;
  refundMethod: SettlementMethod | null;
  createdAt: string;
}

export interface ImportReport {
  applied: boolean;
  dryRun: boolean;
  rows: number;
  categoriesCreated: number;
  subCategoriesCreated: number;
  brandsCreated: number;
  productsCreated: number;
  skippedExisting: string[];
  stockUnits: number;
  stockValueMinor: number;
  entryNumber: string | null;
}
