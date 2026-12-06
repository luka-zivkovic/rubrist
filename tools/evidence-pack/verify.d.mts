export const PACK_CONTRACT: "rubrist/evaluator-evidence-pack/v1";

export interface EvidencePackCheckResult {
  section: string;
  label: string;
  ok: boolean;
  detail?: string;
}

export interface EvidencePackVerification {
  ok: boolean;
  results: EvidencePackCheckResult[];
  pack?: any;
  artifact?: any;
}

export function canonicalJson(value: unknown): string;
export function wilsonBits(numerator: number, denominator: number): { lowerBinary64: string; upperBinary64: string };
export function expectedMetrics(trial: any, support: any, positiveClass: "pass" | "fail"): unknown;
export function expectedLimitations(artifact: any, executionBinding: any, admissibility: string): Array<{ code: string; statement: string }>;
export function verifyCalibrationArtifact(checks: { check(section: string, label: string, ok: boolean, detail?: string): boolean }, artifact: any): void;
export function verifyEvidencePackBytes(bytes: Uint8Array): EvidencePackVerification;
export function renderReport(result: EvidencePackVerification): string;
