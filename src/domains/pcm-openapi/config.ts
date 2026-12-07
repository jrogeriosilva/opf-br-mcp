// O Portal (página 1062141953) indica o arquivo PCM-current.openapi.yaml de
// feature/correct-paths. O commit da publicação 2026D fixa o conteúdo servido.
export const pcmOpenapiConfig = {
  specName: "pcm",
  // info.version é 1.0.0 e openapi: 3.0.1 identifica o formato do arquivo.
  specVersion: "2026D (commit 8513038)",
  url: "https://raw.githubusercontent.com/OpenBanking-Brasil/pcm-specs/8513038197f2dec0b02eb13a1d816eb966eba6c5/PCM-current.openapi.yaml",
  retryDelaysMs: [2000, 4000, 8000, 16000],
};
