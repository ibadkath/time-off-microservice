import express from 'express';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';

export interface ReceivedRequest {
  employeeId: string;
  locationId: string;
  days: number;
  requestId: number;
}

/**
 * A real Express HTTP server that simulates HCM behaviour for e2e tests.
 *
 * Two operating modes:
 *
 * 1. Static-failure mode (default)
 *    Add an employeeId to `failForEmployees` and every POST /time-off for that
 *    employee returns 422.  Useful for testing the rollback path without caring
 *    about HCM-side balances.
 *
 * 2. Balance-simulation mode (`useBalanceSimulation = true`)
 *    The server maintains its own ledger seeded via `seedHcmBalance()`.
 *    POST /time-off checks and deducts from that ledger, returning 422 when the
 *    HCM-side balance is insufficient.  This models the HCM as a real source of
 *    truth with its own independent balance state — which may diverge from the
 *    microservice's local copy (e.g. after a direct HCM adjustment).
 *
 * Fault-injection flags work in both modes:
 *   - `networkDelayMs`   – artificial latency before responding
 *   - `forceNetworkError` – destroys the socket to simulate a hard network failure
 */
export class MockHcmServer {
  private app: express.Application;
  private server: Server;
  public port: number = 0;

  // ── Interaction log ──────────────────────────────────────────────────────
  public receivedRequests: ReceivedRequest[] = [];

  // ── Static-failure mode ──────────────────────────────────────────────────
  public failForEmployees: Set<string> = new Set();

  // ── Fault injection ──────────────────────────────────────────────────────
  public networkDelayMs: number = 0;
  public forceNetworkError: boolean = false;

  // ── Balance-simulation mode ──────────────────────────────────────────────
  public useBalanceSimulation: boolean = false;
  private hcmBalances = new Map<string, number>();

  constructor() {
    this.app = express();
    this.app.use(express.json());
    this.setupRoutes();
  }

  // ── Public helpers ───────────────────────────────────────────────────────

  /** Seed the HCM-side balance for a given employee+location. */
  seedHcmBalance(employeeId: string, locationId: string, amount: number): void {
    this.hcmBalances.set(this.key(employeeId, locationId), amount);
  }

  /** Inspect the current HCM-side balance (useful for assertions). */
  getHcmBalance(employeeId: string, locationId: string): number | undefined {
    return this.hcmBalances.get(this.key(employeeId, locationId));
  }

  /** Reset all mutable state between tests. */
  reset(): void {
    this.receivedRequests = [];
    this.failForEmployees.clear();
    this.networkDelayMs = 0;
    this.forceNetworkError = false;
    this.useBalanceSimulation = false;
    this.hcmBalances.clear();
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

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

  // ── Private ──────────────────────────────────────────────────────────────

  private key(employeeId: string, locationId: string): string {
    return `${employeeId}:${locationId}`;
  }

  private setupRoutes(): void {
    /**
     * POST /time-off
     * Simulates the HCM real-time sync endpoint.
     */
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

      // Static failure override — takes priority over balance simulation
      if (this.failForEmployees.has(body.employeeId)) {
        return res.status(422).json({ error: 'HCM: Employee flagged for rejection' });
      }

      // Balance simulation: the HCM checks and deducts from its own ledger
      if (this.useBalanceSimulation) {
        const k = this.key(body.employeeId, body.locationId);
        const current = this.hcmBalances.get(k) ?? 0;

        if (current < body.days) {
          return res.status(422).json({
            error: `HCM: Insufficient balance. HCM has ${current}, requested ${body.days}`,
          });
        }

        this.hcmBalances.set(k, parseFloat((current - body.days).toFixed(2)));
      }

      return res.status(200).json({ success: true, requestId: body.requestId });
    });

    /**
     * GET /balance/:employeeId/:locationId
     * Allows tests to inspect the HCM-side balance directly.
     */
    this.app.get(
      '/balance/:employeeId/:locationId',
      (req: express.Request, res: express.Response) => {
        const { employeeId, locationId } = req.params;
        const amount = this.hcmBalances.get(this.key(employeeId, locationId));

        if (amount === undefined) {
          return res.status(404).json({ error: 'No HCM balance record found' });
        }

        return res.status(200).json({ employeeId, locationId, amount });
      },
    );
  }
}
