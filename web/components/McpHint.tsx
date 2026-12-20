import { Button, toast } from "@heroui/react";
import { Box } from "./Box";

/** Props of {@link McpHint}. */
interface McpHintProps {
  /** Absolute URL of the MCP endpoint. */
  endpoint: string;
}

/** The "use it from Claude" panel: the one-line install command, copyable. */
export function McpHint({ endpoint }: McpHintProps) {
  const command = `claude mcp add --transport http eda-3d ${endpoint} --header "Authorization: Bearer xxxx" `;
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(command);
      toast.success("Command copied");
    } catch {
      toast.danger("Cannot access the clipboard");
    }
  };
  return (
    <Box title="/mcp" hint="use it from Claude Code">
      <p className="mb-2 text-dim">Let your agent search and fetch these models through the Model Context Protocol:</p>
      <div className="flex items-start gap-2 rounded-md bg-surface px-3 py-2">
        <span aria-hidden="true" className="select-none text-dim">
          $
        </span>
        <code className="min-w-0 flex-1 break-all text-suggestion">{command}</code>
        <Button size="sm" variant="tertiary" onPress={copy} aria-label="Copy the command">
          copy
        </Button>
      </div>
    </Box>
  );
}
