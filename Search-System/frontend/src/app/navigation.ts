import type {MessageKey} from "../shared/i18n.ts";

export const CONSOLE_BASE="/console";

export interface ConsolePage {
  id:string;
  path:string;
  title:MessageKey;
  intro:MessageKey;
}

export const navigation=[
  {group:"monitor",pages:[
    {id:"overview",path:"/overview",title:"overview",intro:"overviewIntro"},
    {id:"logs",path:"/logs",title:"logs",intro:"logsIntro"},
  ]},
  {group:"search",pages:[
    {id:"playground",path:"/playground",title:"playground",intro:"playgroundIntro"},
    {id:"requests",path:"/requests",title:"requests",intro:"requestsIntro"},
  ]},
  {group:"data",pages:[
    {id:"catalog",path:"/catalog",title:"catalog",intro:"catalogIntro"},
    {id:"transformation",path:"/transformation",title:"transformation",intro:"transformationIntro"},
    {id:"aliases",path:"/aliases",title:"aliases",intro:"aliasesIntro"},
  ]},
  {group:"system",pages:[
    {id:"configuration",path:"/configuration",title:"configuration",intro:"configurationIntro"},
  ]},
] as const satisfies ReadonlyArray<{group:MessageKey;pages:readonly ConsolePage[]}>;

export const pages=navigation.flatMap(group=>Array.from<ConsolePage>(group.pages));
