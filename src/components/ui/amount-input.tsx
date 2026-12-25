"use client";

import type { ChangeEvent, ComponentProps } from "react";
import { Input } from "@/components/ui/input";
import { sanitizeAmountInput } from "@/lib/domain/money";

type AmountInputProps = ComponentProps<typeof Input> & {
  /** Accepts a leading minus (opening balance, receipt discount lines). */
  allowNegative?: boolean;
};

/**
 * Amount field: digits and one decimal comma only (a typed dot becomes a comma), filtered as
 * the user types or pastes. Works with React Hook Form `register` and with controlled values.
 */
export function AmountInput({ allowNegative = false, onChange, ...props }: AmountInputProps) {
  function handleChange(e: ChangeEvent<HTMLInputElement>) {
    const el = e.currentTarget;
    const before = el.value;
    const clean = sanitizeAmountInput(before, { allowNegative });
    if (clean !== before) {
      const caret = Math.max(
        0,
        (el.selectionStart ?? before.length) - (before.length - clean.length),
      );
      el.value = clean;
      el.setSelectionRange(caret, caret);
    }
    onChange?.(e);
  }
  return <Input inputMode="decimal" autoComplete="off" {...props} onChange={handleChange} />;
}
