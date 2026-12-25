import { Module, type DynamicModule } from '@nestjs/common';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';
import { OUTBOX_OPTIONS, OutboxDispatcher, type OutboxOptions } from './outbox.dispatcher.js';

/** The outbox dispatcher and each person's notifications. */
@Module({})
export class NotificationsModule {
  static register(options: OutboxOptions): DynamicModule {
    return {
      module: NotificationsModule,
      controllers: [NotificationsController],
      providers: [
        NotificationsService,
        OutboxDispatcher,
        { provide: OUTBOX_OPTIONS, useValue: options },
      ],
    };
  }
}
