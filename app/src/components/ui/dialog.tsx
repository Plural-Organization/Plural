// Adapted from T3 Code (https://github.com/pingdotgg/t3code), MIT License.
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useRender } from "@base-ui/react/use-render";
import { useGT } from "~/lib/shims";
import { XIcon } from "lucide-react";
import {
  type ComponentProps,
  type CSSProperties,
  createContext,
  type ReactNode,
  use,
  useRef,
  useState,
} from "react";
import { cn } from "~/lib/utils";
import { useNativeTitlebarHeight } from "~/lib/shims";
import { Button, type ButtonSize, type ButtonVariant } from "~/components/ui/button";
import {
  DIALOG_BACKDROP_CLASS,
  DIALOG_MEDIA_BACKDROP_CLASS,
  DIALOG_MEDIA_POPUP_CLASS,
  DIALOG_MOBILE_SHEET_CLASS,
  DIALOG_POPUP_CLASS,
} from "~/components/ui/dialog-styles";
import { ScrollArea } from "~/components/ui/scroll-area";

const ControlledOpenContext = createContext<boolean | undefined>(undefined);

/**
 * A dialog shown as a page of a larger window instead of over it: "open" lets the next dialog
 * down the tree render in place; "inside" is that dialog's own parts. A dialog it opens in turn
 * is an ordinary one again.
 */
const InlineContext = createContext<"open" | "inside" | null>(null);

/** Renders the dialog below it in place, as a section of the window around it. */
function InlineDialogs({ children }: { children: ReactNode }) {
  return <InlineContext value="open">{children}</InlineContext>;
}

function RetainedWhileClosed({ open, children }: { open: boolean; children: ReactNode }) {
  const controlledOpen = use(ControlledOpenContext);
  const isOpen = open && controlledOpen !== false;
  const [retained, setRetained] = useState(children);
  if (isOpen && retained !== children) {
    setRetained(children);
  }
  return isOpen ? children : retained;
}

function renderRetainedPopup(props: ComponentProps<"div">, state: { open: boolean }) {
  return (
    <div {...props}>
      <RetainedWhileClosed open={state.open}>{props.children}</RetainedWhileClosed>
    </div>
  );
}

function Dialog<Payload>(props: DialogPrimitive.Root.Props<Payload>) {
  if (use(InlineContext) === "open") {
    return <InlineContext value="inside">{props.children as ReactNode}</InlineContext>;
  }
  return (
    <InlineContext value={null}>
      <ControlledOpenContext value={props.open}>
        <DialogPrimitive.Root {...props} />
      </ControlledOpenContext>
    </InlineContext>
  );
}

function useDialogActionInitialFocus() {
  const popupRef = useRef<HTMLDivElement>(null);
  const initialFocus = (openType: string) => {
    // Match Base UI: touch opens focus the popup to avoid opening the virtual keyboard.
    if (openType === "touch") return popupRef.current;
    return (
      popupRef.current?.querySelector<HTMLElement>(
        '[data-slot="dialog-action"]:not(:disabled):not([aria-disabled="true"])',
      ) ?? true
    );
  };
  return { popupRef, initialFocus };
}

const DialogPortal = DialogPrimitive.Portal;

function DialogTrigger(props: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogClose(props: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogBackdrop({
  className,
  variant = "default",
  ...props
}: DialogPrimitive.Backdrop.Props & { variant?: "default" | "media" }) {
  return (
    <DialogPrimitive.Backdrop
      forceRender
      className={cn(
        variant === "media" ? DIALOG_MEDIA_BACKDROP_CLASS : DIALOG_BACKDROP_CLASS,
        className,
      )}
      data-slot="dialog-backdrop"
      {...props}
    />
  );
}

function DialogViewport({ className, ...props }: DialogPrimitive.Viewport.Props) {
  return (
    <DialogPrimitive.Viewport
      // Electron drag regions ignore z-index, so without no-drag a click over a header drag strip never reaches the page.
      className={cn(
        "fixed inset-0 z-50 grid grid-rows-[1fr_auto_1fr] justify-items-center p-4 [-webkit-app-region:no-drag]",
        className,
      )}
      data-slot="dialog-viewport"
      {...props}
    />
  );
}

function DialogPopup({
  className,
  children,
  showCloseButton = true,
  closeButtonSize = "icon",
  bottomStickOnMobile = true,
  variant = "default",
  mediaControlsPlacement = "outside",
  layer,
  ...props
}: DialogPrimitive.Popup.Props & {
  /** A z-index class for a dialog opened from an overlay that sits higher than dialogs do. */
  layer?: string;
  showCloseButton?: boolean;
  closeButtonSize?: ButtonSize;
  bottomStickOnMobile?: boolean;
  variant?: "default" | "media";
  mediaControlsPlacement?: "inside" | "outside";
}) {
  const gt = useGT();
  const inline = use(InlineContext) === "inside";
  const { popupRef, initialFocus } = useDialogActionInitialFocus();
  const popup = useRender({
    ref: popupRef,
    render: (
      <DialogPrimitive.Popup
        className={cn(
          variant === "media" ? DIALOG_MEDIA_POPUP_CLASS : DIALOG_POPUP_CLASS,
          "row-start-2 text-popover-foreground",
          variant === "default" && "max-h-full max-w-lg",
          bottomStickOnMobile && DIALOG_MOBILE_SHEET_CLASS,
          className,
        )}
        data-slot="dialog-popup"
        initialFocus={initialFocus}
        render={renderRetainedPopup}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            aria-label={gt("Close", { $context: "button, closes the dialog" })}
            className="absolute end-2 top-2"
            render={<Button size={closeButtonSize} variant="ghost" />}
          >
            <XIcon />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    ),
  });
  // macOS has no CSS window-controls overlay, so use the platform titlebar height.
  const nativeTitlebarHeight = useNativeTitlebarHeight();
  if (inline) {
    return (
      // The window around it closes it: a section's own close button is not shown.
      <div data-slot="dialog-popup" className="flex min-h-0 w-full max-w-2xl flex-1 flex-col text-foreground [&_[data-dialog-close]]:hidden">
        {children as ReactNode}
      </div>
    );
  }
  return (
    <DialogPortal>
      {/* Media opens from inside other overlays (a composer chip, a popover), so it sits above them. */}
      <DialogBackdrop className={cn(variant === "media" && "z-[60]", layer)} variant={variant} />
      <DialogViewport
        className={cn(
          layer,
          bottomStickOnMobile && "max-sm:grid-rows-[1fr_auto] max-sm:p-0 max-sm:pt-12",
          variant === "media" &&
            "z-[60] grid-rows-1 place-items-center px-4 max-[8rem]:px-0 pb-6 pt-[calc(var(--media-dialog-titlebar-height,0px)+1.5rem)] [-webkit-app-region:no-drag]",
          variant === "media" &&
            mediaControlsPlacement === "inside" &&
            "pt-[min(calc(var(--media-dialog-titlebar-height,0px)+1.5rem),50dvh)]",
        )}
        style={
          variant === "media"
            ? ({ "--media-dialog-titlebar-height": `${nativeTitlebarHeight}px` } as CSSProperties)
            : undefined
        }
      >
        {popup}
      </DialogViewport>
    </DialogPortal>
  );
}

/**
 * A modal with a look of its own (the settings sheet, the quick prompt, a studio) under the same keyboard
 * rules as every dialog: Tab stays inside, Escape and a click outside close it, and focus goes back to
 * what opened it. `layout` places the panel on the screen; `scrim` is the dimmed page behind it.
 * `onEscape` may keep it open, as clearing a search before closing does, by returning false.
 */
function DialogSheet({
  open = true,
  onClose,
  label,
  layout,
  scrim,
  className,
  panelRef,
  initialFocus,
  onEscape,
  children,
  ...props
}: Omit<DialogPrimitive.Popup.Props, "className" | "children"> & {
  open?: boolean;
  onClose: () => void;
  label: string;
  layout: string;
  scrim: string;
  className: string;
  panelRef?: React.Ref<HTMLDivElement>;
  onEscape?: () => boolean;
  children: ReactNode;
}) {
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next, details) => {
        if (next) return;
        if (details.reason === "escape-key" && onEscape !== undefined && !onEscape()) {
          details.cancel();
          return;
        }
        onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className={cn("transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0", scrim)} data-slot="dialog-backdrop" />
        {/* Electron drag regions ignore z-index: without no-drag a click over the title bar would not land. */}
        <DialogPrimitive.Viewport className={cn("[-webkit-app-region:no-drag]", layout)} data-slot="dialog-viewport">
          <DialogPrimitive.Popup ref={panelRef} aria-label={label} initialFocus={initialFocus} className={cn("outline-none transition-[opacity,scale] duration-200 ease-out data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0 motion-reduce:transition-none", className)} data-slot="dialog-sheet" {...props}>
            {children}
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

type DialogActionProps = Omit<React.ComponentProps<typeof Button>, "variant"> & {
  variant?: Exclude<ButtonVariant, `${string}destructive${string}`>;
};

function DialogAction(props: DialogActionProps) {
  return <Button data-slot="dialog-action" {...props} />;
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex flex-col gap-2 p-6 in-[[data-slot=dialog-popup]:has([data-slot=dialog-panel])]:pb-3 max-sm:pb-4",
        className,
      )}
      data-slot="dialog-header"
      {...props}
    />
  );
}

function DialogFooter({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & {
  variant?: "default" | "bare";
}) {
  if (use(InlineContext) === "inside") {
    return <div className={cn("flex justify-end gap-2 px-6 py-4 has-[>[data-dialog-close]:only-child]:hidden", className)} data-slot="dialog-footer" {...props} />;
  }
  return (
    <div
      className={cn(
        "flex flex-col-reverse gap-2 px-6 sm:flex-row sm:justify-end sm:rounded-b-[calc(var(--radius-2xl)-1px)]",
        variant === "default" && "border-t bg-muted/72 py-4",
        variant === "bare" && "py-4",
        className,
      )}
      data-slot="dialog-footer"
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  if (use(InlineContext) === "inside") {
    return <h2 className={cn("wrap-anywhere font-semibold text-xl leading-snug", className as string)}>{props.children as ReactNode}</h2>;
  }
  return (
    <DialogPrimitive.Title
      className={cn("wrap-anywhere font-semibold text-xl leading-snug", className)}
      data-slot="dialog-title"
      {...props}
    />
  );
}

function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  if (use(InlineContext) === "inside") {
    return <p className={cn("text-muted-foreground text-sm", className as string)}>{props.children as ReactNode}</p>;
  }
  return (
    <DialogPrimitive.Description
      className={cn("text-muted-foreground text-sm", className)}
      data-slot="dialog-description"
      {...props}
    />
  );
}

function DialogPanel({
  className,
  scrollFade = true,
  ...props
}: React.ComponentProps<"div"> & { scrollFade?: boolean }) {
  return (
    <ScrollArea scrollFade={scrollFade}>
      <div
        className={cn(
          "space-y-4 p-6 in-[[data-slot=dialog-popup]:has([data-slot=dialog-header])]:pt-1 in-[[data-slot=dialog-popup]:has([data-slot=dialog-footer]:not(.border-t))]:pb-1",
          className,
        )}
        data-slot="dialog-panel"
        {...props}
      />
    </ScrollArea>
  );
}

export {
  ControlledOpenContext,
  InlineDialogs,
  renderRetainedPopup,
  Dialog,
  DialogTrigger,
  DialogPortal,
  DialogClose,
  DialogAction,
  useDialogActionInitialFocus,
  DialogBackdrop,
  DialogBackdrop as DialogOverlay,
  DialogPopup,
  DialogPopup as DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogViewport,
  DialogSheet,
};
