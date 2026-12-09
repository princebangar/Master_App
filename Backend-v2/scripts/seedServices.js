/**
 * Dev-only: seeds the home-services catalogue (30 sv_categories + sv_services with discounted pricing, ratings, inclusions & local images).
 *
 *   node scripts/seedServices.js      (re-runnable: matched by normalised name and updated in place, nothing is duplicated)
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { SVCategory, SVService } from '../src/verticals/serviceProvider/domains/catalog/catalog.models.js';

const IMG = (hash) => `/api/v1/files/public/sv/services/${hash}.webp`;

const IMAGES = {
    acService: IMG('69a0c493ff95c0377579fc90447abef1'),
    acGas: IMG('5fd917ea1bfb2f43afe08a03c199fbd5'),
    acInstall: IMG('960144bc23f4f32cc8fc402e378318fa'),
    cleanHome: IMG('f9603118f6369908a360f4e52d953a6d'),
    cleanKitchen: IMG('e5234c24591f9f47d2375e1633c1b79f'),
    cleanBath: IMG('6469731d9c7573691232d786b94d281c'),
    plumbTap: IMG('c735c1c62971e478d134dd4389468ec5'),
    plumbDrain: IMG('b400e636e9dc62fb4ef31606ab6e9774'),
    plumbTank: IMG('3e7205f1e6286af6c71f5305645f0cb7'),
    elecFan: IMG('d093a46ed7549d9eea3b36e19960a19f'),
    elecSwitch: IMG('896944dff60a13f8c1e35a95a64269c5'),
    elecWiring: IMG('cfb0cd1d45a3fca384176c40976e40ba'),
    appWasher: IMG('dab94477eda2652c3c7c8595d8e9637b'),
    appFridge: IMG('d3beebc420019088c9e71526b572c5f8'),
    appMicro: IMG('366bf25fbbc47a252c14edd693944495'),
    salonHair: IMG('814a8d5d3c7c932463a61dce5e84591f'),
    salonFacial: IMG('afda05668ae5dfc05193e6d50357bd77'),
    salonMani: IMG('80a28d66ce7830952048dac9f69dd6f9'),
    extra1: IMG('02c847d6a7d0c0206b826b86084ef981'),
    extra2: IMG('11e5fe05fbd9cf8511d615b6f23a53f1'),
    extra3: IMG('12dac8c0916a885a3d735dad81c4c85c'),
    extra4: IMG('1a3c5f7dced21fd8414e2e7a08bca058'),
    extra5: IMG('1f3224d15a7208aa1f414cfa0aa90bf2'),
    extra6: IMG('2495d9ad0c1bde23b67401d917424104'),
    extra7: IMG('274a3420f8c3bcf87864e99828142528'),
    extra8: IMG('2d6053805a2e7de370f540d042a15ca9'),
    extra9: IMG('350804ce1843b83d40a2d529db5bdbbf'),
    extra10: IMG('4336a6e84416b312ff9c29a8dff0c61c'),
    extra11: IMG('57ce7b897690f9850a2dd870f2ace082'),
    extra12: IMG('58c421a1fc777162f712150a0db04d71'),
    extra13: IMG('9a7c68916b5f800361e9e4be9854a266'),
    extra14: IMG('c52030240f6ae64f289a6d09fbd00a2b'),
    extra15: IMG('c92066c00f0f43f6c612ee2e08cc77d7'),
    extra16: IMG('ee396624d86ba26145a2c6bb8e8bf13a'),
};

const CATALOGUE = [
    {
        name: 'AC Repair',
        description: 'Service, repair and installation for split and window ACs.',
        image: IMAGES.acService,
        services: [
            { name: 'AC Service (Split)', description: 'Deep foam-jet clean of filters, cooling coils and drain line. Price is per AC.', image: IMAGES.acService, price: 599, originalPrice: 799, minutes: 60, max: 5, rating: 4.8, ratingCount: 342, inclusions: ['Foam-jet filter & indoor coil wash', 'Outdoor condenser coil rinse', 'Drain pipe flush & leak check', 'Airflow & cooling temp check'] },
            { name: 'AC Gas Refill', description: 'Vacuum check and refrigerant top-up for low cooling. Price is per AC.', image: IMAGES.acGas, price: 1999, originalPrice: 2499, minutes: 90, max: 3, rating: 4.7, ratingCount: 198, inclusions: ['Nitrogen pressure & leak inspection', 'Complete refrigerant gas top-up', 'Compressor ampere & cooling test', '30-day workmanship warranty'] },
            { name: 'AC Installation', description: 'Standard split AC mounting with bracket alignment and pipe flare check.', image: IMAGES.acInstall, price: 1499, originalPrice: 1799, minutes: 120, max: 3, rating: 4.8, ratingCount: 145, inclusions: ['Indoor & outdoor bracket drilling', 'Copper pipe flaring & tightening', 'Drainage slope & test run', 'Site cleanup after fitting'] },
        ],
    },
    {
        name: 'Cleaning',
        description: 'Home, kitchen and bathroom cleaning by trained helpers.',
        image: IMAGES.cleanHome,
        services: [
            { name: 'Full Home Cleaning', description: 'Floor scrubbing, window tracks, balcony and bathrooms for a 2 BHK home.', image: IMAGES.cleanHome, price: 2499, originalPrice: 3199, minutes: 240, max: 2, rating: 4.8, ratingCount: 280, inclusions: ['Machine floor scrubbing & mopping', 'Cupboard exteriors, fans & cobwebs', 'Kitchen platform & sink degreasing', 'Bathroom tiles & fittings descaling'] },
            { name: 'Kitchen Deep Cleaning', description: 'Heavy grease removal for hob, chimney exterior, tiles and cabinets.', image: IMAGES.cleanKitchen, price: 1299, originalPrice: 1599, minutes: 120, max: 2, rating: 4.7, ratingCount: 215, inclusions: ['Oil & grease stain removal on tiles', 'Chimney filter & hood degreasing', 'Cabinet fronts & shelf wipe-down', 'Sink & tap polishing'] },
            { name: 'Bathroom Cleaning', description: 'Hard-water stain removal and germ disinfection. Price is per bathroom.', image: IMAGES.cleanBath, price: 399, originalPrice: 499, minutes: 45, max: 6, rating: 4.9, ratingCount: 412, inclusions: ['Hard-water scale removal on taps & glass', 'WC bowl & seat sanitization', 'Floor & wall tile machine scrub', 'Mirror & exhaust wipe'] },
        ],
    },
    {
        name: 'Plumbing',
        description: 'Leaks, taps, fittings and blockages.',
        image: IMAGES.plumbTap,
        services: [
            { name: 'Tap / Mixer Repair', description: 'Repair or replacement of leaking bib cocks and basin mixers. Spares extra.', image: IMAGES.plumbTap, price: 199, originalPrice: 279, minutes: 30, max: 6, rating: 4.7, ratingCount: 318, inclusions: ['Spindle / washer inspection', 'Tightening or tap replacement fitment', 'Zero-drip water pressure test', 'Work area clean-up'] },
            { name: 'Drain Blockage Clearing', description: 'Unclogging kitchen sinks, bathroom floor traps or outlet lines.', image: IMAGES.plumbDrain, price: 449, originalPrice: 599, minutes: 60, max: 3, rating: 4.6, ratingCount: 164, inclusions: ['Manual snake & pressure clearing', 'Floor trap debris extraction', 'Full water flow verification', 'Trap seal refitting'] },
            { name: 'Water Tank Cleaning', description: 'Hygienic dewatering, sludge removal and anti-bacterial wash up to 1000 L.', image: IMAGES.plumbTank, price: 899, originalPrice: 1199, minutes: 90, max: 2, rating: 4.8, ratingCount: 127, inclusions: ['Draining & bottom silt removal', 'High-pressure wall & floor scrub', 'Safe food-grade disinfection rinse', 'Cover & float valve check'] },
        ],
    },
    {
        name: 'Electrician',
        description: 'Switches, fans, lights and wiring faults.',
        image: IMAGES.elecFan,
        services: [
            { name: 'Fan Repair / Installation', description: 'Ceiling or wall fan installation, capacitor swap and wobble balancing.', image: IMAGES.elecFan, price: 249, originalPrice: 329, minutes: 40, max: 8, rating: 4.8, ratingCount: 389, inclusions: ['Secure downrod & clamp tightening', 'Capacitor & regulator check', 'Noise & speed inspection', 'Safe wiring insulation'] },
            { name: 'Switch & Socket Repair', description: 'Replacement of burnt sockets, modular switches or regulators. Price per point.', image: IMAGES.elecSwitch, price: 99, originalPrice: 149, minutes: 20, max: 15, rating: 4.9, ratingCount: 512, inclusions: ['Loose phase & neutral tightening', 'Switch/socket plate replacement', 'Polarity & load testing', 'Protective power cut-off handling'] },
            { name: 'Wiring Fault Check', description: 'Diagnosis and resolution for tripping MCBs, short circuits or phase loss.', image: IMAGES.elecWiring, price: 349, originalPrice: 449, minutes: 60, max: 2, rating: 4.7, ratingCount: 143, inclusions: ['DB & MCB load check with tester', 'Faulty loop isolation & repair', 'Earthing voltage verification', 'Safety check across circuits'] },
        ],
    },
    {
        name: 'Appliance Repair',
        description: 'Washing machine, refrigerator, microwave and more.',
        image: IMAGES.appWasher,
        services: [
            { name: 'Washing Machine Repair', description: 'Complete fault check for front-load, top-load or semi-auto washers.', image: IMAGES.appWasher, price: 399, originalPrice: 549, minutes: 60, max: 2, rating: 4.7, ratingCount: 229, inclusions: ['Spin, drain pump & inlet valve check', 'Drum bearing & belt inspection', 'Error code troubleshooting', 'Post-repair rinse & spin test'] },
            { name: 'Refrigerator Repair', description: 'Cooling issue, thermostat, compressor relay and frost fault diagnosis.', image: IMAGES.appFridge, price: 449, originalPrice: 599, minutes: 60, max: 2, rating: 4.6, ratingCount: 175, inclusions: ['Thermostat, relay & overload test', 'Drain tray & defrost heater check', 'Door gasket seal inspection', 'Cooling recovery verification'] },
            { name: 'Microwave Repair', description: 'No-heating, turntable motor and keypad/touch panel repair.', image: IMAGES.appMicro, price: 349, originalPrice: 449, minutes: 45, max: 2, rating: 4.7, ratingCount: 112, inclusions: ['Magnetron, fuse & HV diode check', 'Door micro-switch safety test', 'Turntable & control check', 'Live heating test run'] },
        ],
    },
    {
        name: 'Salon at Home',
        description: 'Grooming and beauty at your doorstep.',
        image: IMAGES.salonHair,
        services: [
            { name: 'Haircut (Men)', description: 'Precision haircut with head massage and quick styling at home.', image: IMAGES.salonHair, price: 299, originalPrice: 399, minutes: 45, max: 4, rating: 4.8, ratingCount: 304, inclusions: ['Sanitized scissors, combs & clippers', 'Custom haircut & neckline trim', 'Post-cut clean sweep with cape', 'Quick dry & styling finish'] },
            { name: 'Facial & Cleanup', description: 'Deep pore cleansing, gentle exfoliation, massage and glow pack.', image: IMAGES.salonFacial, price: 799, originalPrice: 1099, minutes: 60, max: 3, rating: 4.8, ratingCount: 186, inclusions: ['Single-use branded facial kit', 'Steam & blackhead extraction', 'Relaxing lymphatic face massage', 'Hydrating brightening peel mask'] },
            { name: 'Manicure & Pedicure', description: 'Nail grooming, cuticle care, scrub, massage and polish.', image: IMAGES.salonMani, price: 999, originalPrice: 1299, minutes: 75, max: 3, rating: 4.7, ratingCount: 152, inclusions: ['Warm soak & cuticle care', 'Heel filing & sea-salt scrub', 'Relaxing hand & foot massage', 'Nail shaping & gloss coat'] },
        ],
    },
    {
        name: 'Carpentry',
        description: 'Door hinges, handles, wardrobe locks and furniture fixes.',
        image: IMAGES.extra1,
        services: [
            { name: 'Door Lock & Hinge Repair', description: 'Alignment of sagging doors, squeaky hinges and mortise locks.', image: IMAGES.extra1, price: 249, originalPrice: 349, minutes: 45, max: 5, rating: 4.7, ratingCount: 138, inclusions: ['Hinge tightening & oil lubrication', 'Lock cylinder & latch alignment', 'Frame clearance check', 'Wood shaving cleanup'] },
            { name: 'Curtain Rod & Shelf Mounting', description: 'Wall drilling and mounting for rods, wall shelves and mirrors.', image: IMAGES.extra2, price: 299, originalPrice: 399, minutes: 45, max: 6, rating: 4.8, ratingCount: 194, inclusions: ['Spirit-level marking', 'Dust-free wall anchor drilling', 'Brackets & rod tight fitting', 'Load stability check'] },
        ],
    },
    {
        name: 'Painting',
        description: 'Wall touch-ups, room painting and damp-proof coats.',
        image: IMAGES.extra3,
        services: [
            { name: 'Wall Touch-Up & Putty', description: 'Patching nail holes, damp flaking paint and accent wall touch-up.', image: IMAGES.extra3, price: 799, originalPrice: 999, minutes: 90, max: 4, rating: 4.6, ratingCount: 91, inclusions: ['Loose paint scraping', 'Wall putty filling & sanding', 'Primer + 2 finish touch-up coats', 'Floor sheet masking'] },
            { name: 'Single Room Repaint', description: 'Complete plastic emulsion refresh for 1 standard bedroom.', image: IMAGES.extra4, price: 3499, originalPrice: 4499, minutes: 300, max: 3, rating: 4.8, ratingCount: 74, inclusions: ['Furniture covering & masking', 'Sanding & crack filling', 'Dual roller emulsion finish', 'Complete room cleanup'] },
        ],
    },
    {
        name: 'Pest Control',
        description: 'Cockroach, termite, mosquito and bed-bug treatments.',
        image: IMAGES.extra5,
        services: [
            { name: 'Cockroach & Ant Control (2 BHK)', description: 'Odourless gel baiting and safe crevice spray treatment.', image: IMAGES.extra5, price: 899, originalPrice: 1199, minutes: 60, max: 2, rating: 4.8, ratingCount: 246, inclusions: ['Odourless kitchen & cabinet gel', 'Drain & hinge residual spray', 'Safe for kids & pets once dry', '90-day service warranty'] },
            { name: 'Termite Spot Treatment', description: 'Drill-fill-seal barrier treatment for wood frames and cupboards.', image: IMAGES.extra6, price: 1499, originalPrice: 1899, minutes: 120, max: 2, rating: 4.7, ratingCount: 83, inclusions: ['Moisture & infestation scan', 'Targeted chemical injection', 'Wooden frame sealing', 'Inspection report'] },
        ],
    },
    {
        name: 'Sofa & Carpet Cleaning',
        description: 'Foam shampooing and vacuum extraction for upholstery.',
        image: IMAGES.extra7,
        services: [
            { name: '5-Seater Sofa Shampooing', description: 'Dry vacuuming, gentle upholstery foam scrub and wet extraction.', image: IMAGES.extra7, price: 699, originalPrice: 899, minutes: 75, max: 3, rating: 4.8, ratingCount: 211, inclusions: ['HEPA dry dust vacuuming', 'Fabric-safe stain treatment', 'Mechanized brush shampooing', 'Moisture extraction vacuum'] },
            { name: 'Carpet Deep Wash', description: 'Dust extraction and deodorizing shampoo wash up to 100 sq.ft.', image: IMAGES.extra8, price: 599, originalPrice: 799, minutes: 60, max: 4, rating: 4.7, ratingCount: 98, inclusions: ['Deep beater vacuuming', 'Odour-neutralizing shampoo', 'Edge & fringe brushing', 'Quick-dry extraction'] },
        ],
    },
    {
        name: 'RO & Water Purifier',
        description: 'RO filter servicing, membrane swap and TDS checks.',
        image: IMAGES.extra9,
        services: [
            { name: 'RO Complete Servicing', description: 'Filter cartridge wash, membrane flush and drinking TDS calibration.', image: IMAGES.extra9, price: 399, originalPrice: 549, minutes: 45, max: 3, rating: 4.8, ratingCount: 168, inclusions: ['Sediment & carbon housing wash', 'TDS & pH level testing', 'Pump pressure inspection', 'Leak-free pipe check'] },
            { name: 'RO Uninstallation / Reinstall', description: 'Safe wall removal or re-mounting with inlet valve setup.', image: IMAGES.extra10, price: 499, originalPrice: 649, minutes: 60, max: 2, rating: 4.7, ratingCount: 64, inclusions: ['Inlet valve & reject pipe fitment', 'Wall mounting alignment', 'Tank sanitization flush', 'Output TDS check'] },
        ],
    },
    {
        name: 'CCTV & Security',
        description: 'HD/IP camera installation, DVR setup and cable check.',
        image: IMAGES.extra11,
        services: [
            { name: 'CCTV Camera Setup (1 Camera)', description: 'Camera mounting, BNC/DC cabling and mobile viewing config.', image: IMAGES.extra11, price: 599, originalPrice: 799, minutes: 60, max: 8, rating: 4.8, ratingCount: 89, inclusions: ['Wall drill & bracket mount', 'BNC + power connector termination', 'NVR/DVR channel pairing', 'Phone app live-view setup'] },
        ],
    },
    {
        name: 'RO & Chimney Care',
        description: 'Kitchen chimney deep degreasing, suction and motor care.',
        image: IMAGES.cleanKitchen,
        services: [
            { name: 'Chimney Deep Cleaning', description: 'Baffle/filter soak degreasing and blower blade oil cleanup.', image: IMAGES.cleanKitchen, price: 649, originalPrice: 899, minutes: 60, max: 2, rating: 4.8, ratingCount: 176, inclusions: ['Filter hot chemical soak wash', 'Blower wheel & oil collector clean', 'Touch panel & LED check', 'Suction noise & RPM verify'] },
        ],
    },
    {
        name: 'Geyser & Heater',
        description: 'Thermostat, heating element and descaling for water heaters.',
        image: IMAGES.extra12,
        services: [
            { name: 'Geyser Service & Descaling', description: 'Tank scale flush, element inspection and thermostat check.', image: IMAGES.extra12, price: 449, originalPrice: 599, minutes: 60, max: 4, rating: 4.7, ratingCount: 119, inclusions: ['Inner tank sediment flush', 'Heating coil & anode inspection', 'Auto cut-off thermostat test', 'Safety valve pressure check'] },
        ],
    },
    {
        name: 'Inverter & UPS',
        description: 'Inverter backup troubleshooting and battery water top-up.',
        image: IMAGES.elecWiring,
        services: [
            { name: 'Inverter Checkup & Battery Service', description: 'Terminal cleaning, distilled water top-up and backup load test.', image: IMAGES.elecWiring, price: 349, originalPrice: 449, minutes: 45, max: 3, rating: 4.7, ratingCount: 77, inclusions: ['Rust & sulfate terminal cleanup', 'Gravity & distilled water check', 'Charging ampere verification', 'Backup changeover test'] },
        ],
    },
    {
        name: 'TV & Mounting',
        description: 'LED/QLED TV wall mounting and concealed cable routing.',
        image: IMAGES.extra13,
        services: [
            { name: 'LED TV Wall Mount (Up to 55")', description: 'Bubble-leveled wall bracket installation and HDMI setup.', image: IMAGES.extra13, price: 499, originalPrice: 699, minutes: 45, max: 4, rating: 4.9, ratingCount: 151, inclusions: ['Laser/spirit-level alignment', 'Heavy-duty wall anchor fitting', 'TV bracket hook & lock', 'Wi-Fi & HDMI source check'] },
        ],
    },
    {
        name: 'Furniture Assembly',
        description: 'Flat-pack beds, study desks, wardrobes and office chairs.',
        image: IMAGES.extra14,
        services: [
            { name: 'Bed / Wardrobe Assembly', description: 'Complete nut-bolt and channel assembly of flat-pack furniture.', image: IMAGES.extra14, price: 699, originalPrice: 899, minutes: 90, max: 3, rating: 4.8, ratingCount: 108, inclusions: ['Part inventory verification', 'Frame, slats & drawer fitment', 'Door alignment & buffer pads', 'Packing debris cleanup'] },
        ],
    },
    {
        name: 'Glass & Aluminum',
        description: 'Sliding window tracks, mesh doors and glass hardware.',
        image: IMAGES.extra15,
        services: [
            { name: 'Sliding Window Track Repair', description: 'Roller replacement, track cleanup and smooth glide tuning.', image: IMAGES.extra15, price: 399, originalPrice: 549, minutes: 45, max: 6, rating: 4.6, ratingCount: 62, inclusions: ['Track rail deep clean', 'Worn roller adjustment/swap', 'Window lock alignment', 'Silicone spray glide test'] },
        ],
    },
    {
        name: 'Waterproofing',
        description: 'Bathroom tile grouting, terrace cracks and damp sealing.',
        image: IMAGES.plumbTank,
        services: [
            { name: 'Bathroom Epoxy Grouting', description: 'Sealing water-leaking bathroom tile joints with waterproof grout.', image: IMAGES.plumbTank, price: 1299, originalPrice: 1699, minutes: 120, max: 3, rating: 4.7, ratingCount: 84, inclusions: ['Old crumbling grout scraping', 'Joint cleaning & drying', 'Waterproof epoxy grout application', 'Tile wipe & curing check'] },
        ],
    },
    {
        name: 'Mattress Cleaning',
        description: 'Dust-mite removal, UV sanitization and stain treatment.',
        image: IMAGES.extra16,
        services: [
            { name: 'Double Mattress Sanitization', description: 'Deep extraction vacuum, mild enzyme stain clean & sanitize.', image: IMAGES.extra16, price: 599, originalPrice: 799, minutes: 50, max: 4, rating: 4.8, ratingCount: 132, inclusions: ['Dual-sided HEPA mite vacuum', 'Light spot & odour treatment', 'Steam/sanitizing mist pass', 'Drying airflow check'] },
        ],
    },
    {
        name: 'Car Wash at Home',
        description: 'Doorstep foam wash, interior vacuum and dashboard polish.',
        image: IMAGES.extra7,
        services: [
            { name: 'Doorstep Car Foam & Vacuum', description: 'Eco-wash exterior shine, wheel clean and cabin vacuum.', image: IMAGES.extra7, price: 449, originalPrice: 599, minutes: 50, max: 4, rating: 4.8, ratingCount: 215, inclusions: ['Microfiber body wash & wax', 'Alloy & tyre dressing', 'Interior carpet & seat vacuum', 'Glass & dashboard polish'] },
        ],
    },
    {
        name: 'Bike Service at Home',
        description: 'Engine oil change, chain lube and brake tuning at home.',
        image: IMAGES.extra8,
        services: [
            { name: 'General Two-Wheeler Tune-Up', description: 'Spark plug clean, air filter blow, chain tension & wash.', image: IMAGES.extra8, price: 399, originalPrice: 549, minutes: 60, max: 4, rating: 4.7, ratingCount: 149, inclusions: ['Chain clean, tension & lube', 'Brake shoe & cable adjustment', 'Air filter & spark plug clean', 'Dry foam body shine'] },
        ],
    },
    {
        name: 'Packers & Helpers',
        description: 'Furniture rearranging, appliance shifting and packing crew.',
        image: IMAGES.extra14,
        services: [
            { name: '2-Hour Heavy Shifting Helper', description: 'Trained helper for in-home furniture or appliance moving.', image: IMAGES.extra14, price: 499, originalPrice: 649, minutes: 120, max: 4, rating: 4.6, ratingCount: 73, inclusions: ['Safe lifting straps & pads', 'Room-to-room placement', 'Scratch-free floor care', '2 full hours on site'] },
        ],
    },
    {
        name: 'Gardening & Lawn',
        description: 'Balcony pot repotting, pruning and organic pest care.',
        image: IMAGES.extra4,
        services: [
            { name: 'Balcony Garden Refresh', description: 'Pruning, soil aeration, fertilizer mix and pest spray for up to 15 pots.', image: IMAGES.extra4, price: 449, originalPrice: 599, minutes: 60, max: 3, rating: 4.8, ratingCount: 95, inclusions: ['Dry leaf trimming & pruning', 'Top-soil turning & compost boost', 'Neem oil organic spray', 'Balcony sweep after work'] },
        ],
    },
    {
        name: 'Laundry & Ironing',
        description: 'Steam pressing, curtain wash and delicate garment care.',
        image: IMAGES.extra10,
        services: [
            { name: 'Home Steam Press (25 Clothes)', description: 'Hygienic steam ironing at your doorstep for shirts, sarees & suits.', image: IMAGES.extra10, price: 299, originalPrice: 399, minutes: 60, max: 5, rating: 4.8, ratingCount: 164, inclusions: ['Temperature-safe steam press', 'Hanger / crisp fold option', '25 garments included', 'Zero scorch guarantee'] },
        ],
    },
    {
        name: 'Computer & Wi-Fi',
        description: 'Router mesh setup, laptop tune-up and printer fixing.',
        image: IMAGES.extra11,
        services: [
            { name: 'Wi-Fi Router & Mesh Setup', description: 'Dead-zone optimization, dual-band setup and extender pairing.', image: IMAGES.extra11, price: 299, originalPrice: 399, minutes: 45, max: 3, rating: 4.8, ratingCount: 122, inclusions: ['Signal strength room audit', 'SSID & WPA3 security config', 'Repeater / LAN cable crimp', 'Speed test across rooms'] },
        ],
    },
    {
        name: 'Massage & Spa',
        description: 'Stress-relief deep tissue, head & foot therapy at home.',
        image: IMAGES.salonFacial,
        services: [
            { name: 'Full Body Stress Relief (60 min)', description: 'Calming aromatic oil therapy on portable cushioned mat.', image: IMAGES.salonFacial, price: 1199, originalPrice: 1499, minutes: 60, max: 2, rating: 4.9, ratingCount: 208, inclusions: ['Hygienic disposable sheets', 'Aromatic warm herbal oil', 'Shoulder, back & leg release', 'Fresh towel clean-up'] },
        ],
    },
    {
        name: 'Pet Grooming',
        description: 'Dog/cat bath, nail clip, ear clean and coat brushing at home.',
        image: IMAGES.extra16,
        services: [
            { name: 'Dog Bath & Grooming Session', description: 'Gentle tick/flea wash, blow-dry, brush-out and paw trim.', image: IMAGES.extra16, price: 799, originalPrice: 999, minutes: 75, max: 3, rating: 4.9, ratingCount: 141, inclusions: ['Vet-approved pH-balanced shampoo', 'Nail clipping & paw pad trim', 'Ear cleaning & eye wipe', 'Blow-dry & fur dematting'] },
        ],
    },
    {
        name: 'Tailoring at Home',
        description: 'Measurements, saree blouse fitting, hemming and alterations.',
        image: IMAGES.extra12,
        services: [
            { name: 'Alteration Pickup & Fitting', description: 'Doorstep pin fitting for jeans, kurtis, blazers and dresses.', image: IMAGES.extra12, price: 199, originalPrice: 249, minutes: 30, max: 6, rating: 4.7, ratingCount: 88, inclusions: ['Master tailor pin measurements', 'Hem, waist & sleeve notes', 'Matched thread finishing', '48-hour doorstep return'] },
        ],
    },
    {
        name: 'Solar & Rainwater',
        description: 'Rooftop solar panel wash and rainwater filter cleaning.',
        image: IMAGES.extra9,
        services: [
            { name: 'Solar Panel Soft-Brush Wash', description: 'De-dusted soft microfiber wash for maximum kWh output (up to 5 kW).', image: IMAGES.extra9, price: 699, originalPrice: 899, minutes: 60, max: 3, rating: 4.8, ratingCount: 69, inclusions: ['Non-abrasive soft brush clean', 'Bird-dropping & dust removal', 'Junction box visual check', 'Before/after generation check'] },
        ],
    },
];

const norm = (s) => String(s).trim().toLowerCase().replace(/\s+/g, ' ');

await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
try {
    let order = 1;
    let cats = 0;
    let svcs = 0;
    for (const c of CATALOGUE) {
        const catUpdate = {
            name: c.name,
            nameNormalized: norm(c.name),
            description: c.description,
            sortOrder: order++,
            status: 'active',
        };
        if (c.image) catUpdate.image = c.image;
        const cat = await SVCategory.findOneAndUpdate(
            { nameNormalized: norm(c.name), deletedAt: null },
            { $set: catUpdate },
            { upsert: true, new: true, setDefaultsOnInsert: true },
        );
        cats += 1;
        let sOrder = 1;
        for (const s of c.services) {
            const svcUpdate = {
                name: s.name,
                nameNormalized: norm(s.name),
                description: s.description,
                pricePaise: s.price * 100,
                originalPricePaise: (s.originalPrice || 0) * 100,
                inclusions: s.inclusions || [],
                rating: s.rating || 0,
                ratingCount: s.ratingCount || 0,
                durationMinutes: s.minutes,
                maxQuantity: s.max,
                zoneIds: [],
                sortOrder: sOrder++,
                status: 'active',
            };
            if (s.image) svcUpdate.image = s.image;
            await SVService.findOneAndUpdate(
                { categoryId: cat._id, nameNormalized: norm(s.name), deletedAt: null },
                { $set: svcUpdate },
                { upsert: true, new: true, setDefaultsOnInsert: true },
            );
            svcs += 1;
        }
        console.log(`${String(cats).padStart(2, '0')}. ${c.name}: ${c.services.length} services`);
    }
    console.log(`done: ${cats} categories, ${svcs} services`);
} finally {
    await mongoose.disconnect();
}
