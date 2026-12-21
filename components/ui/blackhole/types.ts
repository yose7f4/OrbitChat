import type * as React from 'react';

export interface BlackHoleHeroSectionProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Camera distance from the hole, in horizon radii. */
  distance?: number;
  /** How far the camera sits above the disc, in degrees. */
  elevation?: number;
  /** Where the camera sits around the hole, in degrees. */
  azimuth?: number;
  /** Degrees the camera swings around the hole each second. */
  orbitSpeed?: number;
  /** Turns the picture about the line of sight, in degrees. */
  roll?: number;
  /** Vertical field of view, in degrees. */
  fov?: number;
  /** Inner edge of the disc, in horizon radii. */
  diskInner?: number;
  /** Outer edge of the disc. */
  diskOuter?: number;
  /** Half-thickness of the disc at its inner edge. */
  diskThickness?: number;
  /** How much gas there is. */
  diskDensity?: number;
  /** Overall brightness of the gas before tone mapping. */
  brightness?: number;
  /** Turns of the inner rim per second. */
  spinSpeed?: number;
  /** Size of the turbulence in the gas. Higher is finer. */
  grain?: number;
  /** Relativistic beaming, 0 to 1. */
  doppler?: number;
  /** Brightest gas, at the inner rim. */
  hotColor?: string;
  /** Mid-disc. */
  midColor?: string;
  /** Coolest gas, at the outer edge. */
  coolColor?: string;
  /** Background stars, 0 to 2. */
  starBrightness?: number;
  /** Bloom, 0 to 2. */
  glow?: number;
  /** Exposure into the tone curve. */
  exposure?: number;
  /** Corner darkening, 0 to 1. */
  vignette?: number;
  /** Steps each ray may take. */
  steps?: number;
  /** Render scale, 0.5 to 1. */
  resolution?: number;
  /** Cap on device pixel ratio. */
  maxDpr?: number;
  /** Where the hole sits in the frame, as fractions of width and height. */
  focus?: [number, number];
  /** Lays a veil over one edge so text can sit there and still be read. */
  scrim?: 'none' | 'left' | 'right' | 'top' | 'bottom';
  /** How dark that edge gets, 0 to 1. */
  scrimStrength?: number;
  /** Freeze on the current frame. */
  paused?: boolean;
  children?: React.ReactNode;
}
