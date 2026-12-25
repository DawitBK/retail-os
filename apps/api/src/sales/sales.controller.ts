import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ZodValidationPipe } from '@retail/kit';
import { Once, type OnceKey } from '../common/idempotency.js';
import { CurrentUser, Roles, STAFF, type Principal } from '../common/auth.js';
import {
  createReceiptSchema,
  createSaleSchema,
  idParamsSchema,
  listSalesQuerySchema,
  voidSaleSchema,
  type CreateReceipt,
  type CreateSale,
  type ListSalesQuery,
  type VoidSale,
} from './sales.contract.js';
import { SalesService } from './sales.service.js';

const idParams = new ZodValidationPipe(idParamsSchema);
const TILL = ['owner', 'manager', 'cashier'] as const;
const MANAGERS = ['owner', 'manager'] as const;

@Controller('api/v1/sales')
export class SalesController {
  constructor(@Inject(SalesService) private readonly sales: SalesService) {}

  @Roles(...TILL)
  @Post()
  create(
    @CurrentUser() actor: Principal,
    @Body(new ZodValidationPipe(createSaleSchema)) body: CreateSale,
    @Once() once: OnceKey | undefined,
  ) {
    return this.sales.create(actor, body, once);
  }

  /** Cashiers see their own sales; everyone else sees all of them. The accountant reads, never sells. */
  @Roles(...STAFF)
  @Get()
  list(
    @CurrentUser() actor: Principal,
    @Query(new ZodValidationPipe(listSalesQuerySchema)) query: ListSalesQuery,
  ) {
    return this.sales.list(actor, query);
  }

  @Roles(...STAFF)
  @Get(':id')
  get(@CurrentUser() actor: Principal, @Param(idParams) p: { id: string }) {
    return this.sales.get(actor, p.id);
  }

  @Roles(...MANAGERS)
  @Post(':id/void')
  @HttpCode(200)
  void(
    @CurrentUser() actor: Principal,
    @Param(idParams) p: { id: string },
    @Body(new ZodValidationPipe(voidSaleSchema)) body: VoidSale,
    @Once() once: OnceKey | undefined,
  ) {
    return this.sales.void(actor, p.id, body, once);
  }

  @Roles(...TILL)
  @Post(':id/payments')
  receivePayment(
    @CurrentUser() actor: Principal,
    @Param(idParams) p: { id: string },
    @Body(new ZodValidationPipe(createReceiptSchema)) body: CreateReceipt,
    @Once() once: OnceKey | undefined,
  ) {
    return this.sales.receivePayment(actor, p.id, body, once);
  }
}
