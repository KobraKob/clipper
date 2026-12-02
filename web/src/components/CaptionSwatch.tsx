"use client";

import { CAPTION_STYLE_OPTIONS, type CaptionStyleOption } from "@/lib/captionStyles";

type CaptionPreviewSwatchProps = {
  styleKey: string;
  size?: "md" | "compact";
};

/**
 * Shared SVG swatch illustrating how a caption preset renders base/active words and highlights.
 */
export function CaptionPreviewSwatch({ styleKey, size = "md" }: CaptionPreviewSwatchProps) {
  const option: CaptionStyleOption =
    CAPTION_STYLE_OPTIONS.find((o) => o.key === styleKey) || CAPTION_STYLE_OPTIONS[0];

  if (size === "compact") {
    const words = option.upper ? ["STOP", "SCROLLING"] : ["Stop", "scrolling"];
    return (
      <svg
        viewBox="0 0 180 34"
        className="h-8 w-36 shrink-0 rounded-md bg-body/80"
        aria-hidden="true"
      >
        <rect x="0" y="0" width="180" height="34" rx="6" fill="currentColor" opacity="0.18" />
        <text
          x="52"
          y="22"
          textAnchor="middle"
          fill={option.base}
          stroke={option.stroke}
          strokeWidth="2.5"
          paintOrder="stroke"
          fontSize="12"
          fontWeight="800"
        >
          {words[0]}
        </text>
        {option.activeBg ? (
          <rect x="86" y="7" width="78" height="20" rx="4" fill={option.activeBg} />
        ) : null}
        <text
          x="125"
          y="22"
          textAnchor="middle"
          fill={option.active}
          stroke={option.activeBg ? "none" : option.stroke}
          strokeWidth="2.5"
          paintOrder="stroke"
          fontSize="12"
          fontWeight="800"
        >
          {words[1]}
        </text>
      </svg>
    );
  }

  const words = styleKey === "one_word" ? ["THIS"] : ["MAKE", "IT", "COUNT"];

  return (
    <svg
      viewBox="0 0 260 56"
      role="img"
      aria-label={`Illustrative caption preview: ${option.label}`}
      className="h-14 w-full rounded-lg bg-body"
    >
      <rect x="1" y="1" width="258" height="54" rx="8" fill="#090b12" stroke="rgba(255,255,255,0.14)" />
      {words.length === 1 ? (
        <text
          x="130"
          y="36"
          textAnchor="middle"
          fill={option.active}
          stroke={option.stroke}
          strokeWidth="3"
          paintOrder="stroke"
          fontSize="20"
          fontWeight="900"
        >
          {option.upper ? words[0] : words[0].toLowerCase()}
        </text>
      ) : (
        <g>
          {option.activeBg ? (
            <rect x="106" y="14" width="48" height="26" rx="4" fill={option.activeBg} />
          ) : null}
          <text
            x="68"
            y="34"
            textAnchor="middle"
            fill={option.base}
            stroke={option.stroke}
            strokeWidth="2.5"
            paintOrder="stroke"
            fontSize="15"
            fontWeight="800"
          >
            {option.upper ? words[0] : words[0].toLowerCase()}
          </text>
          <text
            x="130"
            y="34"
            textAnchor="middle"
            fill={option.active}
            stroke={option.activeBg ? "none" : option.stroke}
            strokeWidth="2.5"
            paintOrder="stroke"
            fontSize="15"
            fontWeight="800"
          >
            {option.upper ? words[1] : words[1].toLowerCase()}
          </text>
          <text
            x="194"
            y="34"
            textAnchor="middle"
            fill={option.base}
            stroke={option.stroke}
            strokeWidth="2.5"
            paintOrder="stroke"
            fontSize="15"
            fontWeight="800"
          >
            {option.upper ? words[2] : words[2].toLowerCase()}
          </text>
        </g>
      )}
    </svg>
  );
}
