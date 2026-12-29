import React from 'react';

interface GridOverlayProps {
  visible: boolean;
}

/**
 * Port of GridView.kt:
 * Rule-of-thirds composition grid matching the active viewfinder rectangle.
 */
export const GridOverlay: React.FC<GridOverlayProps> = ({ visible }) => {
  if (!visible) return null;

  return (
    <div
      className="pointer-events-none absolute inset-0 z-10"
      aria-hidden="true"
    >
      {/* Vertical lines */}
      <div className="absolute top-0 bottom-0 left-1/3 w-px bg-white/55" />
      <div className="absolute top-0 bottom-0 left-2/3 w-px bg-white/55" />
      {/* Horizontal lines */}
      <div className="absolute left-0 right-0 top-1/3 h-px bg-white/55" />
      <div className="absolute left-0 right-0 top-2/3 h-px bg-white/55" />
    </div>
  );
};
