-- Until now nothing read the outbox. The events that piled up are history, not news: they are marked as
-- done, so the first start of the dispatcher does not send a message for every sale ever made.
UPDATE outbox_events SET processed_at = now() WHERE processed_at IS NULL;
