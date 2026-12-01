import React, { useState } from 'react';
import { formatShortPeso, type Product } from '../shared/types.ts';

interface CrepeVisualProps {
  product: Product;
  isLocked?: boolean;
  showHeartPrice?: boolean;
}

/**
 * Signature Dream Rolls strawberry-blush heart price stamp (directly inspired by the Sta. Mesa menu board).
 */
export const HeartPriceTag: React.FC<{ centavos: number; muted?: boolean }> = ({
  centavos,
  muted = false,
}) => {
  return (
    <div
      className="relative inline-flex h-7 w-8 sm:h-11 sm:w-12 items-center justify-center select-none"
      aria-label={`Price ${formatShortPeso(centavos)}`}
    >
      <svg
        viewBox="0 0 64 58"
        className={`h-full w-full drop-shadow-xs ${muted ? 'text-[#D6C7BD]' : 'text-[#F48296]'}`}
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M32 54.5C30.8 53.6 6 35.8 6 19.8 6 10.6 13.1 4 21.6 4c5.1 0 8.5 2.4 10.4 5.3C33.9 6.4 37.3 4 42.4 4 50.9 4 58 10.6 58 19.8c0 16-24.8 33.8-26 34.7z" />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center pb-0.5 sm:pb-1 font-mono text-[9px] sm:text-[11px] font-semibold tracking-tight text-white tabular-nums">
        {formatShortPeso(centavos)}
      </span>
    </div>
  );
};

/**
 * Bespoke illustrated crepe cross-section for secondary menu items (slot 7+ beyond the 6 photo assets)
 * and ribboned Combo Gift Boxes, maintaining 100% cohesive Dream Rolls visual craft.
 */
const CustomCrepeSvg: React.FC<{ product: Product }> = ({ product }) => {
  const key = product.visualKey;

  if (product.category === 'combo_box') {
    const isSix = key === 'combo_box_6' || (product.components?.length ?? 0) >= 6;
    const rollColors = isSix
      ? ['#F59E0B', '#4A352C', '#EF4444', '#65A30D', '#7C3AED', '#4B77BE']
      : ['#F59E0B', '#4A352C', '#EF4444', '#7C3AED'];

    return (
      <svg viewBox="0 0 320 240" className="h-full w-full" role="img" aria-label={product.name}>
        <rect width="320" height="240" fill="#FFFDF7" />
        {/* Soft bakery parchment shadow */}
        <ellipse cx="160" cy="206" rx="116" ry="14" fill="#EBDCCB" opacity="0.65" />
        {/* Cream pastry gift box */}
        <rect x="48" y="64" width="224" height="134" rx="18" fill="#FFFFFF" stroke="#EBDCCB" strokeWidth="4" />
        <rect x="58" y="74" width="204" height="114" rx="12" fill="#F9F3E9" />
        {/* Crepe rolls arranged neatly inside */}
        {rollColors.map((fill, idx) => {
          const cols = isSix ? 3 : 2;
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          const cx = isSix ? 96 + col * 64 : 116 + col * 88;
          const cy = 108 + row * 50;
          return (
            <g key={idx}>
              <ellipse cx={cx} cy={cy} rx={isSix ? 24 : 32} ry={isSix ? 17 : 20} fill={fill === '#4A352C' ? '#5C3D2E' : fill === '#7C3AED' ? '#A78BFA' : '#F6D58E'} />
              <ellipse cx={cx} cy={cy} rx={isSix ? 18 : 25} ry={isSix ? 12 : 14} fill="#FFFFFF" />
              <circle cx={cx - 6} cy={cy - 2} r={isSix ? 4 : 5} fill={fill} />
              <circle cx={cx + 6} cy={cy + 3} r={isSix ? 4 : 5} fill={fill} />
              <circle cx={cx + 1} cy={cy - 4} r={isSix ? 3.5 : 4} fill={fill} opacity="0.85" />
            </g>
          );
        })}
        {/* Dream Rolls red signature satin bow on top */}
        <path d="M160 54c-18-16-42-10-34 6 5 10 22 8 34 2 12 6 29 8 34-2 8-16-16-22-34-6z" fill="#9E1B24" />
        <circle cx="160" cy="60" r="6" fill="#F48296" />
        <text
          x="160"
          y="224"
          textAnchor="middle"
          fontSize="12"
          fontWeight="700"
          fill="#4B77BE"
          fontFamily="Fraunces, Georgia, serif"
        >
          {isSix ? 'assorted box of 6' : 'classic box of 4'}
        </text>
      </svg>
    );
  }

  // Flavor-accurate single crepe cross-section SVG for Nutella / Biscoff / Custom flavors
  const isNutella = key.includes('nutella');
  const isBiscoff = key.includes('biscoff');
  const isMango = key.includes('mango');
  const isStrawberry = key.includes('strawberr');
  const isBanana = key.includes('banana');

  const fruitColor = isMango
    ? '#F59E0B'
    : isStrawberry
      ? '#DC2626'
      : isBanana
        ? '#FDE047'
        : product.accentColor;

  const swirlColor = isNutella ? '#4E2A1E' : isBiscoff ? '#B86B27' : product.accentColor;

  return (
    <svg viewBox="0 0 320 240" className="h-full w-full" role="img" aria-label={product.name}>
      <rect width="320" height="240" fill="#FFFDF7" />
      <ellipse cx="164" cy="192" rx="108" ry="15" fill="#EBDCCB" opacity="0.7" />
      {/* Golden toasted crepe roll body */}
      <path
        d="M66 138 C66 84 114 66 178 66 C234 66 262 96 262 138 C262 174 238 186 176 186 C108 186 66 174 66 138 Z"
        fill="#F4CE7C"
        stroke="#DFAC55"
        strokeWidth="3"
      />
      {/* Front sliced face */}
      <ellipse cx="146" cy="134" rx="76" ry="52" fill="#F7DC9C" stroke="#E5B664" strokeWidth="3" />
      {/* Fluffy whipped cream interior */}
      <ellipse cx="146" cy="134" rx="64" ry="42" fill="#FFFFFF" />
      {/* Rich Nutella or Biscoff drizzle swirl */}
      <path
        d="M92 132 Q122 108 150 128 T200 130 Q174 158 140 150 T92 132 Z"
        fill={swirlColor}
        opacity="0.88"
      />
      {/* Chunks of fruit / cookies */}
      <rect x="108" y="114" width="19" height="16" rx="5" fill={fruitColor} stroke="#FFFDF7" strokeWidth="1.5" />
      <rect x="136" y="108" width="21" height="17" rx="6" fill={fruitColor} stroke="#FFFDF7" strokeWidth="1.5" />
      <rect x="164" y="116" width="19" height="16" rx="5" fill={fruitColor} stroke="#FFFDF7" strokeWidth="1.5" />
      <rect x="120" y="138" width="20" height="16" rx="5" fill={fruitColor} stroke="#FFFDF7" strokeWidth="1.5" />
      <rect x="150" y="140" width="20" height="15" rx="5" fill={fruitColor} stroke="#FFFDF7" strokeWidth="1.5" />
      {/* Side garnish (Lotus Biscoff biscuit or Nutella swirl dollop) */}
      {isBiscoff && (
        <g transform="translate(214, 152) rotate(-14)">
          <rect width="46" height="24" rx="5" fill="#B86B27" stroke="#8C4E19" strokeWidth="2" />
          <text x="23" y="16" textAnchor="middle" fontSize="9" fontWeight="700" fill="#FDE68A" fontFamily="Plus Jakarta Sans, sans-serif">
            BISCOFF
          </text>
        </g>
      )}
      {isNutella && (
        <g transform="translate(226, 166)">
          <ellipse cx="18" cy="12" rx="22" ry="11" fill="#4E2A1E" />
          <path d="M8 10 Q18 -6 28 10" fill="#5D3224" />
        </g>
      )}
      {isBanana && (
        <g transform="translate(54, 156)">
          <circle cx="14" cy="14" r="13" fill="#FEF08A" stroke="#EAB308" strokeWidth="2" />
          <circle cx="14" cy="14" r="2" fill="#A16207" />
        </g>
      )}
      {isStrawberry && (
        <g transform="translate(54, 152)">
          <path d="M16 4 C26 4 29 18 16 30 C3 18 6 4 16 4 Z" fill="#DC2626" />
          <path d="M10 6 L16 2 L22 6" stroke="#15803D" strokeWidth="3" fill="none" />
        </g>
      )}
    </svg>
  );
};

export const CrepeVisual: React.FC<CrepeVisualProps> = ({
  product,
  isLocked = false,
  showHeartPrice = true,
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div className="relative aspect-[4/3] w-full overflow-hidden rounded-t-xl bg-[#FFFDF7]">
      {product.imageUrl && !imgFailed ? (
        <img
          src={product.imageUrl}
          alt={product.name}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className={`h-full w-full object-cover transition-transform duration-200 ${
            isLocked ? 'grayscale opacity-50' : 'group-hover:scale-[1.03]'
          }`}
        />
      ) : (
        <div className={`h-full w-full ${isLocked ? 'grayscale opacity-50' : ''}`}>
          <CustomCrepeSvg product={product} />
        </div>
      )}

      {showHeartPrice && (
        <div className="absolute right-1 bottom-1 sm:right-2.5 sm:bottom-2">
          <HeartPriceTag centavos={product.retailPriceCentavos} muted={isLocked} />
        </div>
      )}
    </div>
  );
};
