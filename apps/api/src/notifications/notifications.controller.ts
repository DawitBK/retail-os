import { Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ZodValidationPipe } from '@retail/kit';
import { CurrentUser, Roles, STAFF, type Principal } from '../common/auth.js';
import {
  idParamsSchema,
  listNotificationsQuerySchema,
  type ListNotificationsQuery,
} from './notifications.contract.js';
import { NotificationsService } from './notifications.service.js';

@Controller('api/v1/notifications')
export class NotificationsController {
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  @Roles(...STAFF)
  @Get()
  list(
    @CurrentUser() actor: Principal,
    @Query(new ZodValidationPipe(listNotificationsQuerySchema)) query: ListNotificationsQuery,
  ) {
    return this.notifications.list(actor, query);
  }

  @Roles(...STAFF)
  @Get('unread-count')
  unreadCount(@CurrentUser() actor: Principal) {
    return this.notifications.unreadCount(actor);
  }

  @Roles(...STAFF)
  @HttpCode(200)
  @Post('read-all')
  readAll(@CurrentUser() actor: Principal) {
    return this.notifications.readAll(actor);
  }

  @Roles(...STAFF)
  @HttpCode(204)
  @Post(':id/read')
  async read(
    @CurrentUser() actor: Principal,
    @Param(new ZodValidationPipe(idParamsSchema)) params: { id: string },
  ): Promise<void> {
    await this.notifications.read(actor, params.id);
  }
}
