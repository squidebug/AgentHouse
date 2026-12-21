// A session's or a sub-agent's character, as dots: its face, the eyes of its
// mood, and what the mood adds beside it (drops of sweat at work, the letters
// of sleep, a mark held up while it waits for the user). It stands next to the status, which says the
// same in words: so it is for the eye alone. It moves by the beat of the page
// (workspace/beat.ts), which stands still when the system asks for less motion.
import { memo } from 'react';
import { v } from '../../theme/tokens';
import { drawing, EYE_APART, EYES, INK, SIDE, SWEAT, type Mood } from '../../workspace/characters';

interface Props {
  /** The number of the character (`SessionInfo.face`, or `agentFace`). */
  face: number;
  mood: Mood;
  /** Its side in px: a multiple of four keeps the dots even enough at any zoom. */
  size?: number;
}

export const Character = memo(function Character({ face, mood, size = 20 }: Props) {
  return (
    <svg className={`ah-ch ah-ch-${mood}`} aria-hidden width={size} height={size} viewBox={`0 0 ${SIDE} ${SIDE}`} shapeRendering="crispEdges" style={{ flex: 'none', overflow: 'visible' }}>
      <g className="ah-ch-body">
        {drawing(face).map((dots) => (
          <rect key={`${dots.x}/${dots.y}`} x={dots.x} y={dots.y} width={dots.width} height={1} fill={dots.fill} />
        ))}
        <g className="ah-ch-eyes" fill={INK}>
          {EYES[mood].flatMap(([x, y]) => [<rect key={`l${x}/${y}`} x={x} y={y} width={1} height={1} />, <rect key={`r${x}/${y}`} x={x + EYE_APART} y={y} width={1} height={1} />])}
        </g>
      </g>
      {mood === 'working' && (
        <g fill={SWEAT}>
          {/* A drop flying off each side of the head, one after the other. */}
          <path className="ah-ch-drop1" d="M-1 2h1v1h-1z M-2 3h2v2h-2z" />
          <path className="ah-ch-drop2" d="M16 4h1v1h-1z M16 5h2v2h-2z" />
        </g>
      )}
      {mood === 'idle' && (
        <g style={{ fill: v.on2 }}>
          {/* A small z, and a larger one above it. */}
          <path className="ah-ch-z1" d="M13 1h3v1h-3z M14 2h1v1h-1z M13 3h3v1h-3z" />
          <path className="ah-ch-z2" d="M16 -4h3v1h-3z M18 -3h1v1h-1z M17 -2h1v1h-1z M16 -1h3v1h-3z" />
        </g>
      )}
      {mood === 'asking' && <path d="M15 -3h2v4h-2z M15 2h2v2h-2z" style={{ fill: v.warn }} />}
    </svg>
  );
});
