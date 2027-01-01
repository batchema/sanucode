import { createContext } from "react";

export const PdfPageTarget = createContext<{
  /** One-based, as printed in the citation. */
  readonly page: number;
  readonly requestId: number;
  readonly onHandled: () => void;
} | null>(null);
