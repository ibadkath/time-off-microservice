import { Entity, PrimaryGeneratedColumn, Column, Unique } from 'typeorm';

const numericTransformer = {
  to: (value: number) => value,
  from: (value: string | number) => (value === null ? null : parseFloat(String(value))),
};

@Entity('balances')
@Unique(['employeeId', 'locationId'])
export class Balance {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  employeeId: string;

  @Column()
  locationId: string;

  @Column('decimal', { precision: 10, scale: 2, transformer: numericTransformer })
  amount: number;
}
