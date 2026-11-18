export function formatMarketNumber(value: string | number, precision = 2): string {
  return Number(value).toLocaleString("en-US", {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
}

export function formatInrGrouped(value: string | number, precision = 2): string {
  return Number(value).toLocaleString("en-IN", {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
}
