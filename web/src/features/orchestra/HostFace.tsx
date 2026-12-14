import { memo } from 'react';
import { useStore } from '@/store';
import { Icon } from '@/ui/icons';
import { flank, headroom, paint, sizeOf } from '../composer/companions/sprites';
import type { Pose } from '../composer/companions/stage';

/** A still frame for each actual lifecycle change. No idle animation clock. */
export const HostFace = memo(function HostFace({ pose }: { pose: Pose }) {
  const hidden = useStore((s) => s.settings['ui.companions'] === 'off');
  if (hidden) return <Icon name="sparkle" size={20} />;
  const { width, height } = sizeOf('chan');
  return (
    <canvas
      aria-hidden
      className="host-face"
      width={width + flank * 2}
      height={height + headroom}
      ref={(canvas) => {
        if (canvas)
          paint(
            canvas,
            { id: 'chan', face: -1, pose, start: 0, end: 1000, held: false, flying: false },
            200,
            'idle',
            true,
          );
      }}
    />
  );
});
