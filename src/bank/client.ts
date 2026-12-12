import type { ChargeRequest, LedgerResponse, Receipt } from "./protocol";

/**
 * The client the runtime uses to reach the bank. It runs in the agent process and speaks
 * HTTP, because the bank is another process with another database.
 */

export class BankError extends Error {
  override name = "BankError";
  /** Null means the call never got an answer, which is the retryable case. */
  readonly status: number | null;

  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }

  /** 5xx and no answer are transient. A 4xx means we sent something wrong, so retrying is waste. */
  get retryable(): boolean {
    return this.status === null || this.status >= 500;
  }
}

export type Bank = { charge(request: ChargeRequest): Promise<Receipt> };

function endpoint(baseUrl: string, path: string): string {
  return new URL(path, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`).toString();
}

async function getJson<T>(url: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
  } catch (error) {
    throw new BankError(`bank unreachable: ${(error as Error).message}`, null);
  }
  if (!response.ok) throw new BankError(`bank answered ${response.status}`, response.status);
  return (await response.json()) as T;
}

export function httpBank(baseUrl: string): Bank {
  return {
    async charge(request) {
      let response: Response;
      try {
        response = await fetch(endpoint(baseUrl, "charges"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(5_000),
        });
      } catch (error) {
        throw new BankError(`bank unreachable: ${(error as Error).message}`, null);
      }

      const body = (await response.json().catch(() => null)) as
        | (Receipt & { error?: string })
        | null;

      if (!response.ok) {
        throw new BankError(
          `bank answered ${response.status}: ${body?.error ?? "no detail"}`,
          response.status,
        );
      }
      if (!body) throw new BankError("bank answered without a receipt", response.status);
      return body;
    },
  };
}

/** The witness view: what the bank actually holds for a job. */
export async function chargesForJob(baseUrl: string, jobId: string): Promise<LedgerResponse> {
  return getJson<LedgerResponse>(endpoint(baseUrl, `ledger?job=${encodeURIComponent(jobId)}`));
}
