import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ZodValidationPipe } from '@retail/kit';
import { CurrentUser, Roles, STAFF, type Principal } from '../common/auth.js';
import { Once, type OnceKey } from '../common/idempotency.js';
import {
  createCashCountSchema,
  listCashCountsQuerySchema,
  type CreateCashCount,
  type ListCashCountsQuery,
} from './cash-counts.contract.js';
import { CashCountsService } from './cash-counts.service.js';
import {
  decideDamageSchema,
  idParamsSchema,
  rejectDamageSchema,
  type DecideDamage,
  type RejectDamage,
} from './operations.contract.js';

const idParams = new ZodValidationPipe(idParamsSchema);

@Controller('api/v1/cash-counts')
export class CashCountsController {
  constructor(@Inject(CashCountsService) private readonly counts: CashCountsService) {}

  @Roles('owner', 'manager', 'cashier')
  @Post()
  create(
    @CurrentUser() actor: Principal,
    @Body(new ZodValidationPipe(createCashCountSchema)) body: CreateCashCount,
    @Once() once: OnceKey | undefined,
  ) {
    return this.counts.create(actor, body, once);
  }

  @Roles(...STAFF)
  @Get()
  list(
    @CurrentUser() viewer: Principal,
    @Query(new ZodValidationPipe(listCashCountsQuerySchema)) query: ListCashCountsQuery,
  ) {
    return this.counts.list(viewer, query);
  }

  @Roles('owner', 'manager')
  @Post(':id/accept')
  @HttpCode(200)
  accept(
    @CurrentUser() actor: Principal,
    @Param(idParams) p: { id: string },
    @Body(new ZodValidationPipe(decideDamageSchema)) body: DecideDamage,
    @Once() once: OnceKey | undefined,
  ) {
    return this.counts.accept(actor, p.id, body, once);
  }

  @Roles('owner', 'manager')
  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @CurrentUser() actor: Principal,
    @Param(idParams) p: { id: string },
    @Body(new ZodValidationPipe(rejectDamageSchema)) body: RejectDamage,
    @Once() once: OnceKey | undefined,
  ) {
    return this.counts.reject(actor, p.id, body, once);
  }
}
