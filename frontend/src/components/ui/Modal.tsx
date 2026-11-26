import * as React from "react"
import { useEffect, useRef } from "react"
import { cn } from "@/lib/utils"

interface ModalProps {
    isOpen: boolean;
    onClose: () => void;
    children: React.ReactNode;
    className?: string;
}

const FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({ isOpen, onClose, children, className }: ModalProps) {
    const dialogRef = useRef<HTMLDivElement>(null);
    const restoreFocusRef = useRef<Element | null>(null);

    useEffect(() => {
        if (!isOpen) return;
        // Remember what had focus so it can be restored on close.
        restoreFocusRef.current = document.activeElement;

        const dialog = dialogRef.current;
        const focusables = (): HTMLElement[] => {
            if (!dialog) return [];
            return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
                (el) => el.getClientRects().length > 0
            );
        };

        // Move focus into the dialog: the first focusable control, or the
        // dialog container itself when it has none.
        const initial = focusables()[0];
        if (initial) initial.focus();
        else dialog?.focus();

        const handleKeyDown = (event: KeyboardEvent) => {
            // Only the topmost dialog handles keys: if a second dialog were
            // ever open above this one, trapping here would fight its focus.
            const dialogs = document.querySelectorAll('[role="dialog"]');
            if (dialogs.length > 0 && dialogs[dialogs.length - 1] !== dialog) return;
            if (event.key === "Escape") {
                onClose();
                return;
            }
            if (event.key !== "Tab") return;
            const items = focusables();
            if (items.length === 0) {
                event.preventDefault();
                return;
            }
            const first = items[0];
            const last = items[items.length - 1];
            const active = document.activeElement;
            const outside = !dialog || !dialog.contains(active);
            if (event.shiftKey) {
                if (outside || active === first) {
                    event.preventDefault();
                    last.focus();
                }
            } else if (outside || active === last) {
                event.preventDefault();
                first.focus();
            }
        };

        document.addEventListener("keydown", handleKeyDown);
        return () => {
            document.removeEventListener("keydown", handleKeyDown);
            const previous = restoreFocusRef.current;
            if (previous instanceof HTMLElement && document.contains(previous)) {
                previous.focus();
            }
        };
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            {/* Backdrop */}
            <div
                className="absolute inset-0 bg-black/20 backdrop-blur-sm transition-opacity"
                onClick={onClose}
            />

            {/* Modal Dialog */}
            <div
                role="dialog"
                aria-modal="true"
                ref={dialogRef}
                tabIndex={-1}
                className={cn("bg-white rounded-[2rem] shadow-2xl w-full max-w-sm p-6 md:p-8 relative z-10 animate-in fade-in zoom-in-95 duration-200", className)}
            >
                {children}
            </div>
        </div>
    );
}
