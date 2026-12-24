export function Brand() {
  return (
    <div className="brand">
      <svg aria-hidden="true" viewBox="0 0 42 32" fill="currentColor">
        <path d="M12 2h9L10 30H1zm12 0h9L22 30h-9zm12 0h6L31 30h-6z" />
      </svg>
      Cadence
    </div>
  )
}

export function Cover() {
  return (
    <div className="cover" aria-hidden="true">
      <Brand />
      <svg viewBox="0 0 600 620" preserveAspectRatio="xMidYMid slice" fill="none">
        <g transform="rotate(-32 300 310)" stroke="#fff9e9" strokeWidth="3">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => {
            const r = 196 + i * 18
            return <path key={i} d={`M${300 - r} 900 V330 a${r} ${r} 0 0 1 ${2 * r} 0 V900`} />
          })}
        </g>
        <g transform="translate(296 356) rotate(-17)">
          <path fill="#c6ef73" d="M0 -155Q18 -293 200 -223Q137 -121 0 -155" />
          <path stroke="#193bb4" strokeWidth="4" d="M0 -155Q69 -205 160 -215" />
          <circle r="176" fill="#ff632d" />
          <circle r="157" fill="#fff3cd" />
          {Array.from({ length: 10 }, (_, i) => (
            <g key={i} transform={`rotate(${i * 36})`}>
              <path
                fill={i % 3 === 0 ? '#ff8b38' : '#ff6528'}
                d="M-5 -23L-41 -133Q-44 -143 -34 -145Q0 -153 34 -145Q44 -143 41 -133L5 -23Q0 -14 -5 -23"
              />
              {i % 2 === 0 && <path fill="#fff3cd" d="M0 -65Q-13 -87 0 -87Q10 -86 0 -65" />}
            </g>
          ))}
        </g>
      </svg>
      <div className="cover-caption">Nutrition et sport</div>
    </div>
  )
}
