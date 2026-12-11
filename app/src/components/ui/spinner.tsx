// Adapted from T3 Code (https://github.com/pingdotgg/t3code), MIT License.
// Four dots that take turns lighting up. Only their opacity changes: a turning icon inside the
// chat's masked scroll area made the whole area repaint on every frame.
import { useGT } from "~/lib/shims";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "~/lib/utils";

// No default size: inside a Button the parent's svg rule sizes the glyph.
const spinnerVariants = cva("working-dots", {
  variants: {
    size: {
      xs: "size-3",
      sm: "size-3.5",
      md: "size-4",
      lg: "size-5",
    },
    tone: {
      current: "",
      muted: "text-muted-foreground",
    },
  },
  defaultVariants: { tone: "current" },
});

function Spinner({ className, size, tone, ...props }: React.ComponentPropsWithoutRef<"svg"> & VariantProps<typeof spinnerVariants>) {
  const gt = useGT();
  return (
    <svg
      viewBox="0 0 16 16"
      width="24"
      height="24"
      fill="currentColor"
      aria-label={gt("Loading")}
      role="status"
      className={cn(spinnerVariants({ size, tone }), className)}
      {...props}
    >
      <circle cx="8" cy="3" r="2" />
      <circle cx="13" cy="8" r="2" />
      <circle cx="8" cy="13" r="2" />
      <circle cx="3" cy="8" r="2" />
    </svg>
  );
}

export { Spinner };
