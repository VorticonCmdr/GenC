/* Differential fuzz: clown68000 with the COMPAT patches against the one that ships.
   The shipping core also gets a random choice of pages without callbacks. The
   other reaches them through callbacks that are then not counted. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include "libraries/clown68000/source/interpreter/clown68000.h"
#define API(P) void P##_Reset(Clown68000_State*, const Clown68000_ReadWriteCallbacks*); \
 cc_u32f P##_DoCycles(Clown68000_State*, const Clown68000_ReadWriteCallbacks*, cc_u32f);
API(Old) API(New)
cc_u32f New_DoCyclesDirect(Clown68000_State*, const Clown68000_ReadWriteCallbacks*, const Clown68000_DirectMemory*, cc_u32f);
#define PAGE CLOWN68000_PAGE_WORDS
#define PAGES (0x800000/PAGE)
#define WORDS (2*PAGE)
static uint64_t rng;
static uint64_t rnd(void){ rng^=rng<<13; rng^=rng>>7; rng^=rng<<17; return rng*0x2545F4914F6CDD1DULL; }
typedef struct { cc_u16l mem[WORDS]; Clown68000_State s; Clown68000_DirectMemory pages; uint64_t hash; unsigned count, direct; uint64_t stop; int shipping, busy; long vec[64]; } M;
static uint64_t mix(uint64_t h, uint64_t v){ h^=v; h*=0x9E3779B97F4A7C15ULL; return h^h>>29; }
static int resetting; /* Reset passes an uninitialised cycle count, in both cores. */
static void map(M*m,unsigned page,unsigned how){ cc_u16l*p=&m->mem[page*PAGE%WORDS]; m->pages.read[page]=how>0?p:NULL; m->pages.write[page]=how>1?p:NULL; }
/* Returns whether this access may have effects: those to direct pages may not. */
static int note(M*m,uint64_t a,uint64_t b,int direct,cc_bool*stop){
  if(direct){ if(m->shipping&&!resetting){ puts("DIFFER a callback for a direct page"); exit(1); } m->direct++; return 0; }
  if(resetting) b=0;
  m->hash=mix(mix(m->hash,a),b); m->count++; if(m->stop && m->hash%m->stop==0)*stop=cc_true;
  /* What a callback can do on the side: change memory that is direct, raise or drop an interrupt, switch pages. */
  if(m->busy&&!resetting) switch(m->hash>>32&31){
    case 0: m->mem[(m->hash>>40)%WORDS]=m->hash>>20; break;
    case 1: m->s.pending_interrupt=m->hash>>40&7; break;
    case 2: map(m,(m->hash>>40)%PAGES,(m->hash>>20)%3); break; }
  return 1; }
static cc_u16f rd(const void*u,cc_u32f a,cc_bool h,cc_bool l,cc_u32f c,cc_bool*t){ M*m=(M*)u; if(a<128&&!(a&1))m->vec[a/2]++;
  int device=note(m,1ull<<60|(uint64_t)a<<8|h<<1|l,c,m->pages.read[a/PAGE]!=NULL,t)&&m->busy&&a%8==3; /* reads differently every time */
  return (m->mem[a%WORDS]^(device?m->hash>>50:0))&0xFFFF; }
static void wr(const void*u,cc_u32f a,cc_bool h,cc_bool l,cc_u32f c,cc_bool*t,cc_u16f v){ M*m=(M*)u; cc_u16l k=(h?0xff00:0)|(l?0xff:0); note(m,(uint64_t)v<<40|2ull<<60|(uint64_t)a<<8|h<<1|l,c,m->pages.write[a/PAGE]!=NULL,t); m->mem[a%WORDS]=(m->mem[a%WORDS]&~k)|(v&k); }
static void ack(const void*u){ M*m=(M*)u; m->hash=mix(m->hash,0xac); m->s.pending_interrupt=0; }
static M a,b; static cc_u16l image[WORDS];
static unsigned some_address(void){ return (unsigned)(rnd()>>9)&~1u; }
/* Loops that wait, with every way out, and some that only look like it. Returns the first word. */
static int put_loop(int at){
  int i=at; unsigned x=some_address(), branch=0x6000|(rnd()>>30&15)<<8;
  if((branch&0xF00)==0x100) branch=0x6000;
  switch((rnd()>>30)%10){
    case 0: image[i++]=0x60FE; return at;                                              /* bra * */
    case 1: image[i++]=0x4A39|(rnd()>>30)%3<<6; image[i++]=x>>16; image[i++]=x; break; /* tst */
    case 2: image[i++]=0x4A38|(rnd()>>30)%3<<6; image[i++]=x; break;
    case 3: image[i++]=0x0839; image[i++]=rnd()>>30&7; image[i++]=x>>16; image[i++]=x; break; /* btst */
    case 4: image[i++]=0xB079; image[i++]=x>>16; image[i++]=x; break;                  /* cmp.w x,d0 */
    case 5: image[i++]=0x4A50|(rnd()>>30&7); break;                                    /* tst.w (a) */
    case 6: image[i++]=0x4A58|(rnd()>>30&7); break;                                    /* tst.w (a)+ */
    case 7: image[i++]=0x5279|(rnd()>>30&1)<<8; image[i++]=x>>16; image[i++]=x; break; /* addq, subq */
    case 8: image[i++]=0x51C8|(rnd()>>30&7); image[i++]=0xFFFE; break;                 /* dbf */
    case 9: image[i++]=0x3039; image[i++]=x>>16; image[i++]=x; image[i++]=0x0C40; image[i++]=rnd()>>30&3; break; /* move, cmpi */
  }
  image[i]=branch|(((at-i-1)*2)&0xFF);
  return at; }
int main(int c,char**v){
  (void)c;
  long runs=atol(v[1]),halts=0,resets=0; unsigned long accesses=0,direct=0; rng=strtoull(v[2],0,0);
  Clown68000_ReadWriteCallbacks ca={rd,wr,ack,&a},cb={rd,wr,ack,&b};
  b.shipping=1;
  for(long r=0;r<runs;r++){
    if(r%64==0) for(int i=0;i<WORDS;i++) image[i]=rnd()>>20;
    /* vectors: a quarter odd */
    for(int i=0;i<256;i+=2){ image[i]=rnd()>>30; image[i+1]=(rnd()>>30&~1)|((rnd()>>40&3)==0); }
    /* bias some words to instructions that raise or unwind in the middle */
    { static const cc_u16l like[]={0x4E73,0x4E75,0x4E77,0x4E72,0x4AFC,0x4E76,0x4E40,0x4E50,0x4E58,0x4E90,0x4ED0,0x4850,0x48D0,0x4CD0,0x48E0,0x4C98,0x51C8,0x6101,0x6100,0x6001,0x6000,0x80C0,0x81C0,0x4180,0xA000,0xF000,0x007C,0x46C0,0x4890,0x4C90,0x48A0,0x4CD8};
      for(int i=0;i<400;i++) image[256+rnd()%(WORDS-256)]=like[rnd()%32]|(rnd()&7); }
    int loop=(rnd()>>30&3)==0?put_loop(256+(rnd()>>30)%(WORDS-300)):0;
    memset(&a.s,0,sizeof a.s);
    for(int i=0;i<8;i++){ a.s.data_registers[i]=(rnd()>>20&3)?(uint32_t)rnd():(uint32_t)rnd()&7; a.s.address_registers[i]=((uint32_t)(rnd()>>9)&~1u)|((rnd()>>40&3)==0); }
    a.s.supervisor_stack_pointer=((uint32_t)(rnd()>>9)&~1u)|((rnd()>>40&3)==0);
    a.s.user_stack_pointer=((uint32_t)(rnd()>>9)&~1u)|((rnd()>>40&3)==0);
    a.s.program_counter=((uint32_t)(rnd()>>9)&~1u)|((rnd()>>40&31)==0);
    if(loop){ a.s.program_counter=(a.s.program_counter&~(WORDS*2u-1))|loop*2u;
      /* an interrupt handler that returns */
      if(rnd()>>30&1){ int at=256+(rnd()>>30)%(WORDS-300); for(int i=24;i<32;i++){ image[i*2]=0; image[i*2+1]=at*2; }
        unsigned x=some_address(); image[at]=(rnd()>>30&1)?0x5279:0x4279; image[at+1]=x>>16; image[at+2]=x; image[at+3]=0x4E73;
        if(!(rnd()>>30&3)) for(int i=1;i<5;i++) if((image[loop+i]&0xF000)==0x6000){ image[at+1]=image[loop+i-2]; image[at+2]=image[loop+i-1]; } } }
    a.s.status_register=(rnd()>>30)&0xA71F; a.s.instruction_register=rnd()>>30;
    a.s.stopped=(rnd()>>30&31)==0; a.s.pending_interrupt=(rnd()>>30&1)?rnd()>>30&7:0;
    memcpy(a.mem,image,sizeof image); memcpy(b.mem,image,sizeof image);
    a.hash=1;a.count=a.direct=0;a.stop=(rnd()>>30&3)?0:20; a.busy=b.busy=rnd()>>30&1;
    { int most=rnd()>>30&3; for(unsigned i=0;i<PAGES;i++){ unsigned how=(rnd()>>30&3)>=(unsigned)most?2:(rnd()>>30)%3; map(&a,i,how); map(&b,i,how); } }
    b.s=a.s; b.hash=1;b.count=0;b.stop=a.stop;
    int calls=1+(rnd()>>30)%4;
    for(int k=0;k<calls;k++){
      if((rnd()>>30&63)==0){ resetting=1; Old_Reset(&a.s,&ca); New_Reset(&b.s,&cb); resetting=0; resets++; }
      cc_u32f n=1+(rnd()>>30)%((rnd()>>30&1)?60:loop?3000:400);
      cc_u32f x=Old_DoCycles(&a.s,&ca,n),y=New_DoCyclesDirect(&b.s,&cb,&b.pages,n);
      if(x!=y||a.hash!=b.hash||a.count!=b.count||memcmp(&a.s,&b.s,sizeof a.s)||((r&15)==0&&memcmp(a.mem,b.mem,sizeof a.mem))){
        printf("DIFFER run %ld call %d cycles %u/%u accesses %u/%u pc %x/%x sr %x/%x ir %x/%x\n",r,k,x,y,a.count,b.count,a.s.program_counter,b.s.program_counter,a.s.status_register,b.s.status_register,a.s.instruction_register,b.s.instruction_register); return 1; }
      if(a.s.halted) halts++;
      if((rnd()>>30&3)==0){ a.s.pending_interrupt=b.s.pending_interrupt=rnd()>>30&7; }
    }
    accesses+=a.count; direct+=a.direct;
  }
  printf("ok: %ld runs, %lu bus accesses, %lu without a callback, %ld resets, %ld calls ending halted; vector reads:",runs,accesses,direct,resets,halts);
  for(int i=2;i<48;i++) if(a.vec[i]) printf(" %d:%ld",i,a.vec[i]); puts(""); return 0; }
