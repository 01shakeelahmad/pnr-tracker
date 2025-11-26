const puppeteer = require('puppeteer');
const fs = require('fs');
const axios = require('axios');

// ==========================================
// ⚙️ CONFIGURATION (Cloud Ready)
// ==========================================
const CONFIG = {
    // 1. Tries to read from Cloud Secret, falls back to your hardcoded string if running locally
    pnrNumber: process.env.PNR_NUMBER || '8639298965', 
    
    historyFile: 'pnr-history.json',
    
    // 2. Telegram Settings (Reads from Cloud Secrets)
    enableTelegram: true,
    // Use process.env for Cloud, or replace strings for local testing
    telegramToken: process.env.TELEGRAM_TOKEN || 'PASTE_TOKEN_HERE_IF_TESTING_LOCALLY', 
    telegramChatId: process.env.TELEGRAM_CHAT_ID || 'PASTE_CHAT_ID_HERE_IF_TESTING_LOCALLY',
    
    maintenanceStart: 23.5,
    maintenanceEnd: 0.5
};

// ==========================================
// 📨 NOTIFICATION FUNCTIONS
// ==========================================

async function sendTelegram(message) {
    if (!CONFIG.enableTelegram) return;
    
    // Check if tokens are missing (Common error in Cloud setup)
    if (!CONFIG.telegramToken || CONFIG.telegramToken.includes('PASTE_TOKEN')) {
        console.log('⚠️ Telegram Token missing in Environment Variables. Skipping message.');
        return;
    }

    try {
        console.log('📨 Sending Telegram message...');
        const text = encodeURIComponent(message);
        const url = `https://api.telegram.org/bot${CONFIG.telegramToken}/sendMessage?chat_id=${CONFIG.telegramChatId}&text=${text}&parse_mode=Markdown`;
        
        await axios.get(url);
        console.log('✅ Telegram message sent successfully!');
    } catch (error) {
        console.error('❌ Failed to send Telegram:', error.message);
    }
}

// ==========================================
// 🛠️ HELPER FUNCTIONS
// ==========================================

function isMaintenanceWindow() {
    const now = new Date();
    // Adjust time for IST if running on Cloud (UTC server)
    // GitHub servers are UTC. We add 5.5 hours to get IST
    const offset = 5.5; 
    const utcHours = now.getUTCHours() + now.getUTCMinutes() / 60;
    let istHours = utcHours + offset;
    if (istHours >= 24) istHours -= 24;

    if (CONFIG.maintenanceStart < CONFIG.maintenanceEnd) {
        return istHours >= CONFIG.maintenanceStart && istHours < CONFIG.maintenanceEnd;
    } else {
        return istHours >= CONFIG.maintenanceStart || istHours < CONFIG.maintenanceEnd;
    }
}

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

function saveHistory(history) {
    fs.writeFileSync(CONFIG.historyFile, JSON.stringify(history, null, 2));
}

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

// ==========================================
// 🚂 SCRAPING LOGIC
// ==========================================

async function checkPNRStatus() {
    console.log('\n' + '='.repeat(60));
    console.log(`🚂 Checking PNR: ${CONFIG.pnrNumber}`);
    console.log('='.repeat(60));

    if (isMaintenanceWindow()) {
        console.log('⏸️  IRCTC Maintenance Window (11:30 PM - 12:30 AM IST)');
        return null;
    }

    let browser;
    try {
        // 🌐 UPDATED BROWSER LAUNCH FOR CLOUD
        browser = await puppeteer.launch({
            headless: "new", // New headless mode
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage', // Critical for low-memory cloud servers
                '--single-process',
                '--no-zygote'
            ]
        });

        const page = await browser.newPage();
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36');
        await page.setViewport({ width: 1920, height: 1080 }); 

        console.log('🌐 Opening MakeMyTrip PNR Search...');
        await page.goto(`https://rails.makemytrip.com/railways/tgspnrsearch/?pnr=${CONFIG.pnrNumber}`, {
            waitUntil: 'networkidle2',
            timeout: 60000
        });

        // Wait for content
        await new Promise(resolve => setTimeout(resolve, 5000));
        
        // Click "See All" if present
        try {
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
            if (clicked) await new Promise(resolve => setTimeout(resolve, 3000));
        } catch (e) {
            // Ignore click errors
        }

        console.log('📊 Extracting data...');
        
        const pnrData = await page.evaluate((pnrNumber) => {
            const data = {
                pnr: null, trainNumber: null, trainName: null, chartStatus: null,
                passengers: [], coachClass: null, departureTime: null, departureDate: null,
                departureStation: null, arrivalTime: null, arrivalDate: null, arrivalStation: null, travelTime: null
            };

            const bodyText = document.body.innerText;

            // Basic Info
            const pnrMatch = bodyText.match(/PNR[:\s]*(\d{10})/i);
            if (pnrMatch) data.pnr = pnrMatch[1];

            const trainNumberMatch = bodyText.match(/#(\d{5})/);
            if (trainNumberMatch) data.trainNumber = trainNumberMatch[1];

            const trainNameMatch = bodyText.match(/([A-Z][a-z]+(\s[A-Z][a-z]+)*\s(EXP|MAIL|SF|EXPRESS|LTT|RANCHI))/i);
            if (trainNameMatch) {
                const cleanupRegex = /(more\s+passengers|Train\s+Details|Booking\s+Details|Chart Not Prepared|Hide)\s*/ig;
                data.trainName = trainNameMatch[0].replace(cleanupRegex, '').trim();
            }

            const classMatch = bodyText.match(/([A-Z0-9]{2,3}\s*\|\s*[A-Z0-9]{2,3})/);
            if (classMatch) data.coachClass = classMatch[1].trim();
            
            // Schedule
            const timeDateRegex = /(\d{1,2}:\d{2}\s*(?:AM|PM),\s*\d{1,2}\s*[A-Z][a-z]{2})/g;
            const allTimeDateMatches = [...bodyText.matchAll(timeDateRegex)];

            if (allTimeDateMatches.length >= 2) {
                data.departureTime = allTimeDateMatches[0][0].split(',')[0].trim();
                data.departureDate = allTimeDateMatches[0][0].split(',')[1].trim();
                data.arrivalTime = allTimeDateMatches[1][0].split(',')[0].trim();
                data.arrivalDate = allTimeDateMatches[1][0].split(',')[1].trim();
            }
            
            // Passengers
            const lines = bodyText.split('\n');
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].match(/Passenger\s+(\d+)/i)) {
                    const pNum = lines[i].match(/Passenger\s+(\d+)/i)[1];
                    let currentStatus = 'Not found';
                    let bookingStatus = 'Not found';
                    
                    for (let j = i; j < Math.min(i + 5, lines.length); j++) {
                        const statusLine = lines[j];
                        if (statusLine.match(/RLWL[^\d]*(\d+)/i)) {
                            const match = statusLine.match(/RLWL[^\d]*(\d+)/i);
                            if (currentStatus === 'Not found') currentStatus = `RLWL-${match[1]}`;
                            else if (bookingStatus === 'Not found') bookingStatus = `RLWL-${match[1]}`;
                        }
                        if (statusLine.includes('CNF')) currentStatus = 'CNF';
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
        return { timestamp: new Date().toISOString(), ...pnrData };

    } catch (error) {
        console.error('\n❌ Error:', error.message);
        if (browser) await browser.close();
        return null;
    }
}

// ==========================================
// 🚀 MAIN EXECUTION
// ==========================================

async function main() {
    console.log('🚀 IRCTC PNR Status Tracker Started');
    console.log(`📍 Env: ${process.env.CI ? 'Cloud (GitHub Actions)' : 'Local PC'}`);
    
    const history = loadHistory();
    const currentStatus = await checkPNRStatus();

    if (currentStatus) {
        // 1. Prepare Telegram Message
        let msg = `*🚂 PNR Status Update*\n`;
        msg += `PNR: \`${currentStatus.pnr}\`\n`;
        msg += `Train: ${currentStatus.trainNumber} - ${currentStatus.trainName}\n`;
        msg += `Date: ${currentStatus.departureDate}\n`;
        msg += `Time: ${currentStatus.departureTime}\n\n`;
        
        msg += `*Passenger Status:*\n`;
        currentStatus.passengers.forEach(p => {
            msg += `👤 P${p.number}: *${p.currentStatus}*\n`;
        });

        // 2. Check for changes
        if (history.lastStatus) {
            const changes = compareStatus(history.lastStatus, currentStatus);
            if (changes) {
                console.log('\n🔔 STATUS CHANGED!');
                msg += `\n🚨 *STATUS CHANGED!*`;
                changes.forEach(c => msg += `\nP${c.passenger}: ${c.from} ➡️ ${c.to}`);
            } else {
                console.log('\n✓ No changes detected');
            }
        }

        // 3. Save and Send
        history.checks.push(currentStatus);
        history.lastStatus = currentStatus;
        if (history.checks.length > 50) history.checks = history.checks.slice(-50);
        saveHistory(history);

        await sendTelegram(msg);
    }

    console.log('\n✅ Check completed');
}

main().catch(console.error);