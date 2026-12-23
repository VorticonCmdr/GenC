// Cartridge boards that nothing in the ROM describes. Part of player.c.
//
// The header can say that there is an EEPROM, but not which chip it is nor
// which bits of the bus it hangs on, and many games leave even that out. So
// boards are looked up by the product code at $183. This names a piece of
// hardware, nothing here changes how a game runs. A game is only listed if
// chip and wiring are known from a source. docs/m4.md names them.
#ifdef CLOWNMDEMU_EEPROM

// Size, bytes in a page, whether a device address comes first.
#define X24C01 128, 4, cc_false
#define X24C08 1024, 16, cc_true
#define X24C16 2048, 16, cc_true
// Address mask and match for writes, the same for reads, whether any half of
// the word will do, then the bits for SCL, SDA written and SDA read.
#define SEGA 0x200000, 0x200000, 0x200000, 0x200000, cc_false, 1, 0, 0
#define ELECTRONIC_ARTS 0x200000, 0x200000, 0x200000, 0x200000, cc_false, 6, 7, 7
#define CODEMASTERS 0x380000, 0x300000, 0x380000, 0x380000, cc_true, 1, 0, 7

static const struct {
    char product[10];
    EEPROM_Configuration eeprom;
} boards[] = {
    {"00001211", {X24C01, SEGA}},           // Sports Talk Baseball
    {"G-4060", {X24C01, SEGA}},             // Wonder Boy in Monster World
    {"MK-1215", {X24C01, SEGA}},            // Evander Holyfield's Real Deal Boxing
    {"MK-1228", {X24C01, SEGA}},            // Greatest Heavyweights
    {"T-50176", {X24C01, ELECTRONIC_ARTS}}, // Rings of Power
    {"T-50396", {X24C01, ELECTRONIC_ARTS}}, // NHLPA Hockey '93
    {"T-120096", {X24C08, CODEMASTERS}},    // Micro Machines 2
    {"T-120106", {X24C08, CODEMASTERS}},    // Brian Lara Cricket
};

static unsigned header_byte(unsigned at) { return at & 1 ? rom[at / 2] & 255 : rom[at / 2] >> 8; }

// The field reads like "GM T-50396 -00": kind, product, revision.
static void set_board(void) {
    for (unsigned b = 0; b < sizeof boards / sizeof *boards; ++b) {
        const char *c = boards[b].product;
        unsigned at = 0x183;
        while (*c && header_byte(at) == (unsigned char)*c) ++at, ++c;
        if (*c || (header_byte(at) != ' ' && header_byte(at) != '-')) continue;
        ClownMDEmu_SetCartridgeEEPROM(&console, &boards[b].eeprom);
        return;
    }
}

static int has_eeprom(void) { return console.eeprom.size != 0; }

#else // A core without patches/c02-eeprom.
static void set_board(void) {}
static int has_eeprom(void) { return 0; }
#endif
