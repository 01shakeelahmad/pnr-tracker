const puppeteer = require('puppeteer');
const fs = require('fs');

// Configuration
const CONFIG = {
    pnrNumber: '8639298965', // Change this to your PNR
    historyFile: 'pnr-history.json',
    enableWhatsApp: false,
    maintenanceStart: 23.5,
    maintenanceEnd: 0.5
};

// Check if it's maintenance window
function isMaintenanceWindow() {
    const now = new Date();
    const hours = now.getHours() + now.getMinutes() / 60;
    
    if (CONFIG.maintenanceStart < CONFIG.maintenanceEnd) {
        return hours >= CONFIG.maintenanceStart && hours < CONFIG.maintenanceEnd;
    } else {
        return hours >= CONFIG.maintenanceStart || hours < CONFIG.maintenanceEnd;
    }
}

// Load history
function loadHistory() {
    try {
        if (fs.existsSync(CONFIG.historyFile)) {
            const data = fs.readFileSync(CONFIG.historyFile, 'utf8');
            return JSON.parse(data);
        }
    } catch (error) {
        console.log('No history file found, creating new one');
    }
    return { checks: [], lastStatus: null };
}

// Save history
function saveHistory(history) {
    fs.writeFileSync(CONFIG.historyFile, JSON.stringify(history, null, 2));
}

// Check PNR Status
async function checkPNRStatus() {
    console.log('\n' + '='.repeat(60));
    console.log(`🚂 Checking PNR: ${CONFIG.pnrNumber}`);
    console.log(`📅 Time: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`);
    console.log('='.repeat(60));

    if (isMaintenanceWindow()) {
        console.log('⏸️  IRCTC Maintenance Window (11:30 PM - 12:30 AM)');
        console.log('   Skipping check, will try again later...');
        return null;
    }

    let browser;
    try {
        browser = await puppeteer.launch({
            headless: false, // Set to true for background running
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--start-maximized']
        });

        const page = await browser.newPage();
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36');
        await page.setViewport({ width: 1920, height: 1080 }); 

        // 🌐 FIX 1: Use Direct URL to PNR Status Page for efficiency
        console.log('🌐 Opening MakeMyTrip PNR Search Results Directly...');
        await page.goto(`https://rails.makemytrip.com/railways/tgspnrsearch/?pnr=${CONFIG.pnrNumber}`, {
            waitUntil: 'networkidle2',
            timeout: 30000
        });

        // Wait for the content to fully load
        await new Promise(resolve => setTimeout(resolve, 5000));
        
        // 🖱️ FIX 2 (The working fix): Robust click for "See All" using JavaScript Evaluation
        try {
            console.log('🖱️ Checking for "See All" passenger link...');
            
            const clicked = await page.evaluate(() => {
                const buttons = Array.from(document.querySelectorAll('div, button, span, a')).filter(el => 
                    el.innerText && el.innerText.trim().toLowerCase() === 'see all'
                );
                
                if (buttons.length > 0) {
                    buttons[0].click();
                    return true;
                }
                return false;
            });
            
            if (clicked) {
                console.log('   Forced click initiated. Waiting for content expansion.');
                await new Promise(resolve => setTimeout(resolve, 3000));
            } else {
                console.log('   "See All" link not found or already expanded.');
            }
            
        } catch (e) {
            console.log('   Error during forced click attempt:', e.message);
        }

        console.log('📊 Extracting data...');
        
        const pnrData = await page.evaluate((pnrNumber) => {
            const data = {
                pnr: null,
                trainNumber: null,
                trainName: null,
                chartStatus: null,
                passengers: [],
                coachClass: null,
                departureTime: null,
                departureDate: null,
                departureStation: null,
                arrivalTime: null,
                arrivalDate: null,
                arrivalStation: null,
                travelTime: null
            };

            const bodyText = document.body.innerText;

            // Extract PNR
            const pnrMatch = bodyText.match(/PNR[:\s]*(\d{10})/i);
            if (pnrMatch) data.pnr = pnrMatch[1];

            // Extract train number (e.g., #18610)
            const trainNumberMatch = bodyText.match(/#(\d{5})/);
            if (trainNumberMatch) {
                data.trainNumber = trainNumberMatch[1];
            } else {
                 const allFiveDigitNumbers = [...bodyText.matchAll(/(\d{5})/g)];
                 const nonPnrMatch = allFiveDigitNumbers.find(match => match[1] !== pnrNumber.substring(0, 5));
                 if (nonPnrMatch) data.trainNumber = nonPnrMatch[1];
            }

            // Extract train name (e.g., Ltt Ranchi Exp)
            const trainNameMatch = bodyText.match(/([A-Z][a-z]+(\s[A-Z][a-z]+)*\s(EXP|MAIL|SF|EXPRESS|LTT|RANCHI))/i);
            if (trainNameMatch) {
                let rawName = trainNameMatch[0].trim().replace(/\n/g, ' '); 
                
                // 🧹 FIX 3: Remove "Hide" and other scraping artifacts from Train Name
                const cleanupRegex = /(more\s+passengers|Train\s+Details|Booking\s+Details|Chart Not Prepared|Hide)\s*/ig;
                data.trainName = rawName.replace(cleanupRegex, '').trim();
            }

            // Extract Coach Class (e.g., SL | GN)
            const classMatch = bodyText.match(/([A-Z0-9]{2,3}\s*\|\s*[A-Z0-9]{2,3})/);
            if (classMatch) {
                data.coachClass = classMatch[1].trim();
            }
            
            // --- TRIP SCHEDULE EXTRACTION ---

            // Extract Departure/Arrival Time and Date
            const timeDateRegex = /(\d{1,2}:\d{2}\s*(?:AM|PM),\s*\d{1,2}\s*[A-Z][a-z]{2})/g;
            const allTimeDateMatches = [...bodyText.matchAll(timeDateRegex)];

            if (allTimeDateMatches.length >= 2) {
                data.departureTime = allTimeDateMatches[0][0].split(',')[0].trim();
                data.departureDate = allTimeDateMatches[0][0].split(',')[1].trim();
                
                data.arrivalTime = allTimeDateMatches[1][0].split(',')[0].trim();
                data.arrivalDate = allTimeDateMatches[1][0].split(',')[1].trim();
            }
            
            // Extract Stations
            const stationRegex = /(?:\s|^)([A-Za-z\s]+)\s*\(([A-Z]{3,4})\)/g;
            const allStationMatches = [...bodyText.matchAll(stationRegex)];

            if (allStationMatches.length >= 2) {
                // Departure Station (First match)
                data.departureStation = `${allStationMatches[0][1].trim().replace(/(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/, '')} (${allStationMatches[0][2].trim()})`;
                
                // Arrival Station (Last match)
                data.arrivalStation = `${allStationMatches[allStationMatches.length - 1][1].trim()} (${allStationMatches[allStationMatches.length - 1][2].trim()})`;
            }

            // Extract Travel Time (e.g., 26h 10m)
            const travelTimeMatch = bodyText.match(/(\d{1,2}h\s*\d{1,2}m)/i);
            if (travelTimeMatch) {
                data.travelTime = travelTimeMatch[1].trim();
            }
            
            // Extract chart status
            if (bodyText.includes('Chart Not Prepared')) {
                data.chartStatus = 'Chart Not Prepared';
            } else if (bodyText.includes('Chart Prepared')) {
                data.chartStatus = 'Chart Prepared';
            }

            // Extract passengers
            const lines = bodyText.split('\n');
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                
                if (line.match(/Passenger\s+(\d+)/i)) {
                    const pNum = line.match(/Passenger\s+(\d+)/i)[1];
                    
                    let currentStatus = 'Not found';
                    let bookingStatus = 'Not found';
                    
                    for (let j = i; j < Math.min(i + 5, lines.length); j++) {
                        const statusLine = lines[j];
                        
                        // Current status patterns
                        if (statusLine.match(/RLWL[^\d]*(\d+)/i)) {
                            const match = statusLine.match(/RLWL[^\d]*(\d+)/i);
                            if (currentStatus === 'Not found') {
                                currentStatus = `RLWL-${match[1]}`;
                            } else if (bookingStatus === 'Not found') {
                                bookingStatus = `RLWL-${match[1]}`;
                            }
                        }
                        
                        if (statusLine.match(/RLGN[^\d]*(\d+)/i)) {
                            bookingStatus = `RLGN-${statusLine.match(/RLGN[^\d]*(\d+)/i)[1]}`;
                        }
                        
                        if (statusLine.includes('CNF')) {
                            currentStatus = 'CNF';
                        }
                    }
                    
                    data.passengers.push({
                        number: pNum,
                        currentStatus: currentStatus,
                        bookingStatus: bookingStatus
                    });
                }
            }

            return data;
        }, CONFIG.pnrNumber);

        await browser.close();

        // Display results
        console.log('\n✅ PNR Status Retrieved Successfully!\n');
        console.log('📋 TRAIN DETAILS:');
        console.log(`   Train: ${pnrData.trainNumber} - ${pnrData.trainName}`);
        console.log(`   Class: ${pnrData.coachClass}`); 
        console.log(`   Chart: ${pnrData.chartStatus}`);
        
        // 💬 FIX 4: Clean up display formatting for Trip Schedule
        console.log('\n⏱️ TRIP SCHEDULE:');
        console.log(`   From: ${pnrData.departureStation.trim()} at ${pnrData.departureTime} on ${pnrData.departureDate}`);
        console.log(`   To:   ${pnrData.arrivalStation.trim()} at ${pnrData.arrivalTime} on ${pnrData.arrivalDate}`);
        console.log(`   Duration: ${pnrData.travelTime}`);

        console.log('\n👥 PASSENGER STATUS:');
        console.log('   ' + '-'.repeat(55));
        console.log('   | Passenger | Current Status | Booking Status      |');
        console.log('   ' + '-'.repeat(55));
        
        pnrData.passengers.forEach(p => {
            console.log(`   | P${p.number}        | ${p.currentStatus.padEnd(14)} | ${p.bookingStatus.padEnd(19)} |`);
        });
        console.log('   ' + '-'.repeat(55));

        return {
            timestamp: new Date().toISOString(),
            ...pnrData
        };

    } catch (error) {
        console.error('\n❌ Error:', error.message);
        if (browser) await browser.close();
        return null;
    }
}

// Compare status
function compareStatus(oldStatus, newStatus) {
    if (!oldStatus || !newStatus) return null;

    const changes = [];
    
    newStatus.passengers.forEach((newPass, index) => {
        const oldPass = oldStatus.passengers[index];
        
        if (oldPass && oldPass.currentStatus !== newPass.currentStatus) {
            changes.push({
                passenger: newPass.number,
                from: oldPass.currentStatus,
                to: newPass.currentStatus
            });
        }
    });

    return changes.length > 0 ? changes : null;
}

// Main function
async function main() {
    console.log('🚀 IRCTC PNR Status Tracker Started');
    console.log(`📍 Using: MakeMyTrip`);
    console.log(`🆔 PNR: ${CONFIG.pnrNumber}`);
    console.log(`📱 WhatsApp: ${CONFIG.enableWhatsApp ? 'Enabled ✅' : 'Disabled ❌'}`);

    const history = loadHistory();
    const currentStatus = await checkPNRStatus();

    if (currentStatus) {
        if (history.lastStatus) {
            const changes = compareStatus(history.lastStatus, currentStatus);
            
            if (changes) {
                console.log('\n🔔 STATUS CHANGED!');
                changes.forEach(change => {
                    console.log(`   Passenger ${change.passenger}: ${change.from} → ${change.to}`);
                });
            } else {
                console.log('\n✓ No changes detected');
            }
        }

        history.checks.push(currentStatus);
        history.lastStatus = currentStatus;
        
        if (history.checks.length > 50) {
            history.checks = history.checks.slice(-50);
        }
        
        saveHistory(history);
        console.log(`\n💾 History saved (${history.checks.length} checks)`);
    }

    console.log('\n✅ Check completed');
}

main().catch(console.error);