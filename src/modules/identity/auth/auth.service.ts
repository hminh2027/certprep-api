import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { UsersService } from '../users/users.service';
import { CreateUserDto } from '../users/dto';
import * as crypto from 'crypto';

@Injectable()
export class AuthService {
  private readonly botToken: string;

  constructor(
    private readonly jwtService: JwtService,
    private readonly usersService: UsersService,
    private readonly configService: ConfigService,
  ) {
    this.botToken = this.configService.get<string>('TELEGRAM_BOT_TOKEN', '');
  }

  async loginWithTelegram(telegramData: Record<string, string>) {
    // if (!this.verifyTelegramAuth(telegramData)) {
    //   throw new UnauthorizedException('Invalid Telegram auth data');
    // }

    const dto: CreateUserDto = {
      telegramId: telegramData['id'],
      username: telegramData['username'],
      firstName: telegramData['first_name'],
      languageCode: telegramData['language_code'],
    };
    const { user } = await this.usersService.create(dto);

    const payload = {
      sub: user.id,
      telegramId: user.telegramId,
      role: user.role,
    };
    const token = this.jwtService.sign(payload);
    return { user, token };
  }

  async validateToken(token: string) {
    try {
      const payload = this.jwtService.verify(token);
      return this.usersService.findById(payload.sub);
    } catch {
      throw new UnauthorizedException('Invalid token');
    }
  }
}
