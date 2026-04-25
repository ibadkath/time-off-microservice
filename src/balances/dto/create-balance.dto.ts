import { IsString, IsNumber, IsPositive, IsNotEmpty } from 'class-validator';

export class CreateBalanceDto {
  @IsString()
  @IsNotEmpty()
  employeeId: string;

  @IsString()
  @IsNotEmpty()
  locationId: string;

  @IsNumber()
  @IsPositive()
  amount: number;
}
