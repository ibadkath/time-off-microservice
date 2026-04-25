import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';
import { AxiosError } from 'axios';

export interface HcmTimeOffPayload {
  employeeId: string;
  locationId: string;
  days: number;
  requestId: number;
}

@Injectable()
export class HcmService {
  private readonly logger = new Logger(HcmService.name);
  private readonly hcmBaseUrl: string;

  constructor(
    private readonly httpService: HttpService,
    private readonly config: ConfigService,
  ) {
    this.hcmBaseUrl = this.config.get('HCM_BASE_URL', 'http://localhost:3001');
  }

  async submitTimeOff(payload: HcmTimeOffPayload): Promise<void> {
    try {
      await firstValueFrom(this.httpService.post(`${this.hcmBaseUrl}/time-off`, payload));
    } catch (err) {
      const axiosErr = err as AxiosError<{ error: string }>;
      const message =
        axiosErr.response?.data?.error ?? axiosErr.message ?? 'HCM unreachable';
      throw new Error(message);
    }
  }
}
