export function Brand() {
  return (
    <div className="brand">
      <svg
        aria-hidden="true"
        viewBox="0 0 36 36"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
      >
        <path d="M29 9A14 14 0 1 0 29 27M24 13A8 8 0 1 0 24 23" />
        <path d="M18 18H33" stroke="#c56839" />
      </svg>
      Cadence
    </div>
  )
}

export function Cover() {
  return (
    <div className="cover" aria-hidden="true">
      <Brand />
      <svg viewBox="0 0 500 700" preserveAspectRatio="xMidYMid slice" fill="none">
        <g transform="translate(270 350) rotate(-28)">
          {Array.from({ length: 9 }, (_, i) => (
            <path
              key={i}
              d={`M${160 + i * 13} -110 A${194 + i * 16} ${194 + i * 16} 0 1 0 ${160 + i * 13} 110`}
              stroke="#a8ccb5"
              strokeWidth="2"
            />
          ))}
          <circle r="108" fill="#db8051" />
          <path d="M0 0H420" stroke="#fffaf0" strokeWidth="5" />
        </g>
      </svg>
      <div className="cover-caption">Repas et nutrition</div>
    </div>
  )
}
