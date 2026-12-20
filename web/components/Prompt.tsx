import { SearchField } from "@heroui/react";
import { forwardRef } from "react";

/** Props of {@link Prompt}. */
interface PromptProps {
  value: string;
  onChange(value: string): void;
  /** Called on Enter with the current text. */
  onSubmit(value: string): void;
  disabled?: boolean;
}

/**
 * The search box, drawn as Claude Code's input: a rounded grey frame, a `>`
 * prompt that turns orange on focus, a block caret.
 */
export const Prompt = forwardRef<HTMLInputElement, PromptProps>(function Prompt({ value, onChange, onSubmit, disabled }, ref) {
  return (
    <SearchField
      aria-label="Describe the part you are looking for"
      value={value}
      onChange={onChange}
      onSubmit={onSubmit}
      isDisabled={disabled}
      className="group w-full"
    >
      <SearchField.Group className="rounded-lg border border-prompt-border bg-transparent px-3 py-2 shadow-none transition-colors group-focus-within:border-claude">
        <span aria-hidden="true" className="select-none pr-2 text-dim group-focus-within:text-claude">
          &gt;
        </span>
        <SearchField.Input
          ref={ref}
          autoFocus
          maxLength={200}
          placeholder="capacitor 1206, connecteur USB-C, JST XH 4 pin…"
          className="tui-prompt-input flex-1 bg-transparent p-0 text-foreground shadow-none outline-none"
        />
        <SearchField.ClearButton className="text-dim" />
      </SearchField.Group>
    </SearchField>
  );
});
