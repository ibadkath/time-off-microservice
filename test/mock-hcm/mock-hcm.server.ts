import express from 'express';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';

export interface ReceivedRequest {
  employeeId: string;
  locationId: string;
  days: number;
  requestId: number;
}

export class MockHcmServer {
  private app: express.Application;
  private server: Server;
  public port: number = 0;

  public receivedRequests: ReceivedRequest[] = [];
  public failForEmployees: Set<string> = new Set();
  public networkDelayMs: number = 0;
  public forceNetworkError: boolean = false;

  constructor() {
    this.app = express();
    this.app.use(express.json());
    this.setupRoutes();
  }

  private setupRoutes() {
    this.app.post('/time-off', async (req: express.Request, res: express.Response) => {
      const body = req.body as ReceivedRequest;
      this.receivedRequests.push(body);

      if (this.networkDelayMs > 0) {
        await new Promise((r) => setTimeout(r, this.networkDelayMs));
      }

      if (this.forceNetworkError) {
        res.destroy();
        return;
      }

      if (this.failForEmployees.has(body.employeeId)) {
        return res.status(422).json({ error: 'HCM: Insufficient balance in source system' });
      }

      return res.status(200).json({ success: true, requestId: body.requestId });
    });
  }

  async start(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server = createServer(this.app);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = (this.server.address() as AddressInfo).port;
        resolve(this.port);
      });
      this.server.on('error', reject);
    });
  }

  async stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.server) return resolve();
      this.server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  reset() {
    this.receivedRequests = [];
    this.failForEmployees.clear();
    this.networkDelayMs = 0;
    this.forceNetworkError = false;
  }
}
