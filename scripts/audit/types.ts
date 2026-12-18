export interface Finding {
  status:
    | "atualizado"
    | "atualização disponível"
    | "RC disponível"
    | "novo major disponível"
    | "revisar"
    | "inconclusivo"
    | "cobertura incompleta";
  evidence: string;
  url: string;
}
