import { IsString, IsNumber, Min, IsNotEmpty } from 'class-validator';

export class CreateBalanceDto {
  @IsString()
  @IsNotEmpty()
  employeeId: string;

  @IsString()
  @IsNotEmpty()
  locationId: string;

  @IsNumber()
  @Min(0)
  amount: number;
}
