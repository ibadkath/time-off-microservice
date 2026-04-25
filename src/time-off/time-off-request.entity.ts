import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

export enum RequestStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  SYNCED = 'SYNCED',
  REJECTED = 'REJECTED',
}

const numericTransformer = {
  to: (value: number) => value,
  from: (value: string | number) => (value === null ? null : parseFloat(String(value))),
};

@Entity('time_off_requests')
export class TimeOffRequest {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  employeeId: string;

  @Column()
  locationId: string;

  @Column({ type: 'varchar', default: RequestStatus.PENDING })
  status: RequestStatus;

  @Column('decimal', { precision: 10, scale: 2, transformer: numericTransformer })
  days: number;

  @CreateDateColumn()
  createdAt: Date;
}
