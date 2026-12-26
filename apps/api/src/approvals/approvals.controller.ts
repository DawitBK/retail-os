import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ZodValidationPipe } from '@retail/kit';
import { CurrentUser, Roles, type Principal } from '../common/auth.js';
import { Once, type OnceKey } from '../common/idempotency.js';
import {
  approveSchema,
  idParamsSchema,
  listApprovalsQuerySchema,
  rejectSchema,
  type Approve,
  type ListApprovalsQuery,
  type Reject,
} from './approvals.contract.js';
import { ApprovalsService } from './approvals.service.js';

const idParams = new ZodValidationPipe(idParamsSchema);

@Controller('api/v1/approvals')
export class ApprovalsController {
  constructor(@Inject(ApprovalsService) private readonly approvals: ApprovalsService) {}

  @Roles('owner', 'manager')
  @Get()
  list(
    @CurrentUser() viewer: Principal,
    @Query(new ZodValidationPipe(listApprovalsQuerySchema)) query: ListApprovalsQuery,
  ) {
    return this.approvals.list(viewer, query);
  }

  @Roles('owner')
  @Post(':id/approve')
  @HttpCode(200)
  approve(
    @CurrentUser() actor: Principal,
    @Param(idParams) p: { id: string },
    @Body(new ZodValidationPipe(approveSchema)) body: Approve,
    @Once() once: OnceKey | undefined,
  ) {
    return this.approvals.approve(actor, p.id, body, once);
  }

  @Roles('owner')
  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @CurrentUser() actor: Principal,
    @Param(idParams) p: { id: string },
    @Body(new ZodValidationPipe(rejectSchema)) body: Reject,
    @Once() once: OnceKey | undefined,
  ) {
    return this.approvals.reject(actor, p.id, body, once);
  }
}
