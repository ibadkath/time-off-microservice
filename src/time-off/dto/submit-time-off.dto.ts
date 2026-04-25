import { IsString, IsNumber, IsPositive, IsNotEmpty } from 'class-validator';

export class SubmitTimeOffDto {
  @IsString()
  @IsNotEmpty()
  employeeId: string;

  @IsString()
  @IsNotEmpty()
  locationId: string;

  @IsNumber()
  @IsPositive()
  days: number;
}
