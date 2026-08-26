export {};

declare global {
  interface RequestInit {
    targetAddressSpace?: "loopback" | "local" | "public";
  }

  type WebMcpToolAnnotations = {
    readOnlyHint?: boolean;
    untrustedContentHint?: boolean;
  };

  type WebMcpExecutionOptions = { signal: AbortSignal };

  type WebMcpTool = {
    name: string;
    title?: string;
    description: string;
    inputSchema?: Record<string, unknown>;
    annotations?: WebMcpToolAnnotations;
    execute: (input: Record<string, unknown>, options: WebMcpExecutionOptions) => Promise<unknown>;
  };

  interface ModelContext {
    registerTool(tool: WebMcpTool, options?: { signal?: AbortSignal; exposedTo?: string[] }): Promise<void>;
    getTools?(options?: { fromOrigins?: string[] }): Promise<Array<Record<string, unknown>>>;
  }

  interface Document {
    readonly modelContext?: ModelContext;
  }
}
