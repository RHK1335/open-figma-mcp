// Node export (get_screenshot / export_frames_to_pdf).
//
// Exports are started together instead of one after another. Awaiting exportAsync node by node
// made every further SVG wait for Figma's next frame: three icons took ~3 s while each alone took
// 1-2 ms, and with the Figma window in the background or minimized a batch could stall for minutes
// until the bridge timed out. A failing node yields an `error` entry instead of failing the batch.

type ExportFormat = "PNG" | "JPG" | "SVG" | "PDF";

export type ExportEntry = {
  nodeId: string;
  nodeName: string;
  format: ExportFormat;
  width?: number;
  height?: number;
  base64?: string;
  error?: string;
};

/** Started together per wave; waves keep very large selections from flooding Figma. */
const WAVE_SIZE = 25;

export async function exportNodes(
  nodes: any[],
  format: ExportFormat,
  scale: number,
  encode: (bytes: Uint8Array) => string
): Promise<ExportEntry[]> {
  const settings = {
    format,
    constraint: format === "SVG" || format === "PDF" ? undefined : { type: "SCALE", value: scale }
  };
  const exportOne = async (node: any): Promise<ExportEntry> => {
    const entry: ExportEntry = { nodeId: node.id, nodeName: node.name, format };
    if (typeof node.width === "number") entry.width = Math.round(node.width * 100) / 100;
    if (typeof node.height === "number") entry.height = Math.round(node.height * 100) / 100;
    try {
      entry.base64 = encode(await node.exportAsync(settings));
    } catch (error) {
      entry.error = error instanceof Error ? error.message : String(error);
    }
    return entry;
  };

  const results: ExportEntry[] = [];
  for (let index = 0; index < nodes.length; index += WAVE_SIZE) {
    results.push(...(await Promise.all(nodes.slice(index, index + WAVE_SIZE).map(exportOne))));
  }
  return results;
}
