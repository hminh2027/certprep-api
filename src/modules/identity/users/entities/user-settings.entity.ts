import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  UpdateDateColumn,
  OneToOne,
  JoinColumn,
  Check,
} from 'typeorm';
import { User } from './user.entity';

@Entity('user_settings')
@Check('"daily_question_limit" BETWEEN 5 AND 100')
@Check('"srs_interval_multiplier" BETWEEN 0.5 AND 2.0')
export class UserSettings {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'user_id', type: 'uuid', unique: true })
  userId: string;

  @OneToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ name: 'daily_question_limit', type: 'int', default: 20 })
  dailyQuestionLimit: number;

  @Column({ name: 'srs_interval_multiplier', type: 'real', default: 1.0 })
  srsIntervalMultiplier: number;

  @Column({ name: 'active_certification_id', type: 'uuid', nullable: true })
  activeCertificationId?: string;

  @Column({ name: 'reminder_time', type: 'time', default: '08:00' })
  reminderTime: string;

  @Column({ name: 'reminder_enabled', type: 'boolean', default: true })
  reminderEnabled: boolean;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
