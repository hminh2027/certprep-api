import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { User, UserStatus } from './entities/user.entity';
import { UserSettings } from './entities/user-settings.entity';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User)
    private userRepo: Repository<User>,
    @InjectRepository(UserSettings)
    private settingsRepo: Repository<UserSettings>,
  ) {}

  async create(dto: CreateUserDto): Promise<{ user: User; created: boolean }> {
    const existing = await this.userRepo.findOne({
      where: { username: dto.username },
    });

    if (existing) {
      // Update profile fields if provided
      let updated = false;
      if (dto.username && dto.username !== existing.username) {
        existing.username = dto.username;
        updated = true;
      }
      if (dto.firstName && dto.firstName !== existing.firstName) {
        existing.firstName = dto.firstName;
        updated = true;
      }
      if (dto.languageCode && dto.languageCode !== existing.languageCode) {
        existing.languageCode = dto.languageCode;
        updated = true;
      }
      if (updated) {
        await this.userRepo.save(existing);
      }
      return { user: existing, created: false };
    }

    const user = this.userRepo.create({
      username: dto.username,
      firstName: dto.firstName,
      languageCode: dto.languageCode ?? 'en',
    });
    const savedUser = await this.userRepo.save(user);

    // Auto-create default settings
    const settings = this.settingsRepo.create({ userId: savedUser.id });
    await this.settingsRepo.save(settings);

    this.logger.log(
      `User created: id=${savedUser.id}, username=${savedUser.username}`,
    );

    return { user: savedUser, created: true };
  }

  async findById(id: string): Promise<User> {
    const user = await this.userRepo.findOne({ where: { id } });
    if (!user) throw new NotFoundException(`User ${id} not found`);
    return user;
  }

  async findActiveWithReminders(): Promise<
    (User & { settings: UserSettings })[]
  > {
    const users = await this.userRepo
      .createQueryBuilder('user')
      .innerJoinAndMapOne(
        'user.settings',
        UserSettings,
        'settings',
        'settings.user_id = user.id',
      )
      .where('user.status = :status', { status: UserStatus.ACTIVE })
      .andWhere('settings.reminder_enabled = true')
      .getMany();

    return users as (User & { settings: UserSettings })[];
  }
}
