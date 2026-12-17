import { createElement, useId } from 'react';
import { paths } from './iconPaths';

export type IconName = keyof typeof paths;
export function Icon({ name, size=17, fill='none' }: {name: IconName; size?: number; fill?: string}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" fill={fill}
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {paths[name].map(([tag,attrs], i)=>createElement(tag,{...attrs,key:i}))}
  </svg>;
}

export function Logo() {
  return <img width="44" height="44" src="./mark.svg" alt="" />
}

// Two nested paper sheets and a folded tab. Each instance has independent SVG paint ids.
export function Folder({tone}: {tone:number}) {
  const id=useId();
  const [back,light,face] = [
    ['#368f82','#80cbbb','#55b3a1'],['#bb8537','#f6cf83','#e3ac54'],
    ['#557eae','#a6c6ec','#729ed5'],['#8c7bb7','#c4b6e7','#a08cd2'],
    ['#b47056','#f4bda4','#df9077']
  ][tone%5];
  return <svg width="54" height="46" viewBox="0 0 60 50" aria-hidden="true">
    <defs><linearGradient id={id} x2="0" y2="1"><stop stopColor={light}/><stop offset="1" stopColor={face}/></linearGradient></defs>
    <path fill={back} d="M3 10Q3 5 8 5H22Q24 5 26 7L30 11H50Q55 11 55 16V40Q55 45 50 45H8Q3 45 3 40Z"/>
    <rect x="9" y="13" width="40" height="23" rx="2" transform="rotate(-5 29 24)" fill="#e3ecec"/>
    <rect x="8" y="15" width="44" height="22" rx="2" fill="#fff"/>
    <path fill={'url(#'+id+')'} d="M3 22Q3 18 7 18H54Q59 18 58 23L55 41Q54 46 50 46H10Q5 46 5 41Z"/>
    <path d="M11 26h15" stroke="#fff" opacity=".78" strokeWidth="2.6" strokeLinecap="round"/>
  </svg>
}

/** 文献中的高亮行连接到三个主题卡片。 */
export function ReadingArt() {
  return <svg className="reading-art" viewBox="0 0 380 200" fill="none" aria-hidden="true">
    <defs>
      <pattern id="guide" width="15" height="15" patternUnits="userSpaceOnUse">
        <circle cx="1" cy="1" r="1" fill="#59805e" opacity=".24"/>
      </pattern>
      <filter id="paper-shadow" x="-30%" y="-30%" width="180%" height="180%">
        <feDropShadow dx="1" dy="5" stdDeviation="6" floodColor="#1e4829" floodOpacity=".12"/>
      </filter>
    </defs>
    <rect width="380" height="200" fill="url(#guide)"/>
    <g filter="url(#paper-shadow)">
      <rect x="54" y="28" width="113" height="150" rx="8" fill="#bdd7bb" transform="rotate(-9 110 103)"/>
      <rect x="62" y="24" width="115" height="152" rx="8" fill="white"/>
    </g>
    <path d="M80 47H129" stroke="#325b39" strokeWidth="7" strokeLinecap="round"/>
    <path d="M80 63H158 M80 72H136 M80 122H155 M80 131H146 M80 140H158 M80 149H116" stroke="#ccd8cc" strokeWidth="3" strokeLinecap="round"/>
    <rect x="76" y="87" width="88" height="21" fill="#ffe59a" rx="3"/>
    <path d="M82 98H144" stroke="#8b7137" strokeWidth="3" strokeLinecap="round"/>
    <g stroke="currentColor" strokeWidth="3"><path d="M160 98H249M249 42H212V154H249"/></g>
    <circle cx="160" cy="98" r="5" fill="currentColor"/>
    {[42,98,154].map((y,i)=><g key={y} transform={'translate(249 '+y+')'}>
      <rect y="-17" width="91" height="34" rx="9" fill={i===1?'currentColor':'white'} filter="url(#paper-shadow)"/>
      <circle cx="15" r="5" fill={['#82a378','#ffe59a','#b2a3cd'][i]}/>
      <path d="M29 -4H75 M29 4H59" stroke={i===1?'#fff':'#8da18d'} strokeWidth="3" strokeLinecap="round"/>
    </g>)}
  </svg>
}
