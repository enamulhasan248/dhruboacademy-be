import { Global, Module } from '@nestjs/common';
import { ENV, type Env } from '../config/env';
import { MESSAGE_CHANNELS, MessageChannels, SmtpEmailChannel } from './message-channel';
import { OBJECT_STORAGE, S3ObjectStorage, type ObjectStorage } from './object-storage';
import { PAYMENT_GATEWAY, StubPaymentGateway } from './payment-gateway';
import { StubVideoProvider, VIDEO_PROVIDER } from './video-provider';

/** Adapters chosen by env (backend-spec.md Ports). */
@Global()
@Module({
  providers: [
    { provide: OBJECT_STORAGE, inject: [ENV], useFactory: (env: Env) => new S3ObjectStorage(env) },
    { provide: VIDEO_PROVIDER, inject: [OBJECT_STORAGE, ENV], useFactory: (s: ObjectStorage, env: Env) => new StubVideoProvider(s, env) },
    { provide: MESSAGE_CHANNELS, inject: [ENV], useFactory: (env: Env) => new MessageChannels([new SmtpEmailChannel(env)]) },
    { provide: PAYMENT_GATEWAY, inject: [ENV], useFactory: (env: Env) => new StubPaymentGateway(env) },
  ],
  exports: [OBJECT_STORAGE, VIDEO_PROVIDER, MESSAGE_CHANNELS, PAYMENT_GATEWAY],
})
export class PortsModule {}
