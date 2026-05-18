import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './modules/identity/auth/auth.module';
import { UsersModule } from './modules/identity/users/users.module';
import { NotificationModule } from './modules/notification/notification.module';
import { LearningModule } from './modules/learning/learning.module';
import { ContentModule } from './modules/content/content.module';

@Module({
  imports: [
    AuthModule,
    UsersModule,
    NotificationModule,
    LearningModule,
    ContentModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
