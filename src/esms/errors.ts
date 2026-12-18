/** Contract errors (docs/esms-contract.md §11). Messages and details never hold personal data. */
export interface ErrorDetail {
  index?: number;
  field?: string;
  problem?: string;
}

export class EsmsError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: ErrorDetail[],
  ) {
    super(message);
    this.name = 'EsmsError';
  }

  body() {
    return { error: { code: this.code, message: this.message, ...(this.details?.length ? { details: this.details.slice(0, 100) } : {}) } };
  }
}
