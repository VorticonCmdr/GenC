/* Differential fuzz: clownz80 with the COMPAT patches against the one that ships.
   The shipping core reads its RAM directly. The other uses a callback for it,
   which is then not counted. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include "libraries/clownz80/source/interpreter.h"
#define API(P) void P##_Constant_Initialise(void); void P##_State_Initialise(ClownZ80_State*); void P##_Reset(ClownZ80_State*); \
 void P##_Interrupt(ClownZ80_State*, cc_bool); cc_u16f P##_DoInstruction(ClownZ80_State*, const ClownZ80_ReadAndWriteCallbacks*);
API(Old) API(New)
static uint64_t rng;
static uint64_t rnd(void){ rng^=rng<<13; rng^=rng>>7; rng^=rng<<17; return (rng*0x2545F4914F6CDD1DULL)>>24; }
static uint64_t mix(uint64_t h, uint64_t v){ h^=v; h*=0x9E3779B97F4A7C15ULL; return h^h>>29; }
/* 8 KiB of RAM, seen twice, and 48 KiB that need callbacks. */
typedef struct { cc_u8l mem[0x10000]; ClownZ80_State s; uint64_t hash; unsigned count, direct; int shipping; } M;
static cc_u8l *at(M*m,cc_u16f a){ return &m->mem[a<0x4000?a%0x2000:a]; }
static void note(M*m,uint64_t a){ m->hash=mix(mix(m->hash,a),m->s.cycles); m->count++; }
static cc_u16f rd(void*u,cc_u16f a){ M*m=u;
  if(a<0x4000){ if(m->shipping){ puts("DIFFER a callback for a read from RAM"); exit(1); } m->direct++; return *at(m,a); }
  note(m,1ull<<40|a); return a<0x6000?m->hash>>50&0xFF:*at(m,a); } /* 0x4000-0x5FFF reads differently every time */
static void wr(void*u,cc_u16f a,cc_u16f v){ M*m=u; note(m,2ull<<40|(uint64_t)v<<16|a); *at(m,a)=v; }
static cc_u16f in(void*u,cc_u16f a){ M*m=u; note(m,3ull<<40|a); return m->hash>>50&0xFF; }
static void out(void*u,cc_u16f a,cc_u16f v){ M*m=u; note(m,4ull<<40|(uint64_t)v<<16|a); }
static void quiet(void*u,const char*f,...){ (void)u; (void)f; }
static M a,b;
int main(int c,char**v){
  (void)c;
  long runs=atol(v[1]); unsigned long instructions=0,accesses=0,direct=0; rng=strtoull(v[2],0,0);
  const ClownZ80_ReadAndWriteCallbacks ca={rd,wr,in,out,quiet,&a,NULL},cb={rd,wr,in,out,quiet,&b,b.mem};
  Old_Constant_Initialise(); New_Constant_Initialise(); b.shipping=1;
  for(int i=0;i<0x10000;i++) a.mem[i]=rnd();
  for(long r=0;r<runs;r++){
    static const cc_u8l like[]={0xCB,0xED,0xDD,0xFD,0x76,0xFB,0xF3,0xC9,0xFF,0xC7,0xE3,0x36,0x10,0x18,0x20,0x34};
    static const cc_u8l block[]={0xB0,0xB8,0xA0,0xA8,0xB1,0xB9,0x45,0x4D,0x56,0x5E,0x46,0x6F,0x67,0x4B,0x43,0x57};
    /* random bytes, with more prefixes and block instructions than chance gives */
    for(int i=0;i<64;i++) a.mem[rnd()&0xFFFF]=rnd();
    for(int i=0;i<32;i++) a.mem[rnd()&0x1FFF]=like[rnd()&15];
    for(int i=0;i<4;i++){ unsigned x=rnd()&0x1FFE; a.mem[x]=0xED; a.mem[x+1]=block[rnd()&15]; }
    Old_State_Initialise(&a.s);
    a.s.program_counter=(rnd()&7)?rnd()&0x3FFF:rnd()&0xFFFF; a.s.stack_pointer=(rnd()&1)?rnd()&0x3FFF:rnd()&0xFFFF;
    a.s.a=rnd(); a.s.f=rnd(); a.s.b=rnd()&1?rnd():rnd()&3; a.s.c=rnd(); a.s.d=rnd()&0x3F; a.s.e=rnd(); a.s.h=rnd()&0x7F; a.s.l=rnd();
    a.s.a_=rnd(); a.s.f_=rnd(); a.s.b_=rnd(); a.s.c_=rnd(); a.s.d_=rnd(); a.s.e_=rnd(); a.s.h_=rnd(); a.s.l_=rnd();
    a.s.ixh=rnd(); a.s.ixl=rnd(); a.s.iyh=rnd(); a.s.iyl=rnd(); a.s.r=rnd(); a.s.i=rnd();
    a.s.interrupts_enabled=rnd()&1;
#ifdef CLOWNZ80_INTERRUPT_MODES
    a.s.interrupt_mode=rnd()%3; a.s.interrupts_enabled_backup=rnd()&1;
#endif
    a.hash=1; a.count=a.direct=0; b.s=a.s; b.hash=1; b.count=0; memcpy(b.mem,a.mem,sizeof a.mem);
    for(int k=0;k<200;k++){
      unsigned event=rnd()&63;
      if(event<2){ Old_Interrupt(&a.s,event); New_Interrupt(&b.s,event); }
      else if(event==2&&(rnd()&7)==0){ Old_Reset(&a.s); New_Reset(&b.s); }
      const cc_u16f pc=a.s.program_counter, x=Old_DoInstruction(&a.s,&ca), y=New_DoInstruction(&b.s,&cb);
      if(x!=y||a.hash!=b.hash||a.count!=b.count||memcmp(&a.s,&b.s,sizeof a.s)){
        printf("DIFFER run %ld instruction %d at %x: cycles %u/%u accesses %u/%u pc %x/%x\n",r,k,pc,x,y,a.count,b.count,a.s.program_counter,b.s.program_counter); return 1; }
    }
    if(memcmp(a.mem,b.mem,sizeof a.mem)){ printf("DIFFER run %ld memory\n",r); return 1; }
    instructions+=200; accesses+=a.count; direct+=a.direct;
  }
  printf("ok: %ld runs, %lu instructions, %lu bus accesses, %lu without a callback\n",runs,instructions,accesses,direct); return 0; }
