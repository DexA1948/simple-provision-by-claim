const express = require('express');
const mqtt = require('mqtt');
const fs = require('fs');
const path = require('path');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
require('dotenv').config();

const app = express();
app.use(express.json());
app.use(cors());
app.use(express.static('public'));

const claimCertPath = path.join(__dirname, 'nabil-bank-claim-certs', 'claim-cert.pem');
const claimKeyPath = path.join(__dirname, 'nabil-bank-claim-certs', 'claim-private.key');
const rootCAPath = path.join(__dirname, 'nabil-bank-claim-certs', 'AmazonRootCA1.pem');

let claimCert, claimKey, rootCA;

try {
    claimCert = fs.readFileSync(claimCertPath, 'utf8');
    claimKey = fs.readFileSync(claimKeyPath, 'utf8');
    rootCA = fs.readFileSync(rootCAPath, 'utf8');
    console.log('✓ Certificates loaded successfully');
} catch (error) {
    console.error('Error loading certificates:', error.message);
    process.exit(1);
}

function sanitizeAttribute(value) {
    if (!value) return '';
    
    const sanitized = String(value)
        .replace(/\s+/g, '-')
        .replace(/[^a-zA-Z0-9\-_\.]/g, '')
        .substring(0, 128);
    
    return sanitized;
}

function provisionDevice(deviceData) {
    return new Promise((resolve, reject) => {
        const {
            serialNumber,
            verCode,
            deviceVersion,
            category,
            organization
        } = deviceData;

        const iotEndpoint = process.env.IOT_ENDPOINT;
        const templateName = 'pos-template-nabil';
        
        const mqttClient = mqtt.connect(`mqtts://${iotEndpoint}:8883`, {
            cert: claimCert,
            key: claimKey,
            ca: rootCA,
            clientId: `provisioning-${uuidv4()}`,
            clean: true,
            reconnectPeriod: 1000,
            connectTimeout: 30000,
            rejectUnauthorized: true
        });

        let certificateData = null;
        let provisioningData = null;
        let timeoutHandle = null;

        const cleanup = () => {
            if (timeoutHandle) {
                clearTimeout(timeoutHandle);
            }
            mqttClient.end(true);
        };

        timeoutHandle = setTimeout(() => {
            cleanup();
            reject(new Error('Provisioning timeout - operation took too long'));
        }, 60000);

        mqttClient.on('connect', () => {
            console.log('✓ Connected to AWS IoT for provisioning');
            
            mqttClient.subscribe([
                '$aws/certificates/create/json/accepted',
                '$aws/certificates/create/json/rejected',
                `$aws/provisioning-templates/${templateName}/provision/json/accepted`,
                `$aws/provisioning-templates/${templateName}/provision/json/rejected`
            ], (err) => {
                if (err) {
                    cleanup();
                    reject(new Error(`Subscription failed: ${err.message}`));
                    return;
                }
                
                console.log('✓ Subscribed to provisioning topics');
                
                mqttClient.publish('$aws/certificates/create/json', '{}', { qos: 1 }, (err) => {
                    if (err) {
                        cleanup();
                        reject(new Error(`Certificate creation request failed: ${err.message}`));
                    } else {
                        console.log('✓ Certificate creation requested');
                    }
                });
            });
        });

        mqttClient.on('message', (topic, message) => {
            const payload = JSON.parse(message.toString());
            console.log(`Received message on topic: ${topic}`);
            
            if (topic === '$aws/certificates/create/json/accepted') {
                certificateData = payload;
                console.log('✓ Certificate created successfully');
                console.log(`  Certificate ID: ${payload.certificateId}`);
                
                const provisioningPayload = {
                    certificateOwnershipToken: payload.certificateOwnershipToken,
                    parameters: {
                        SerialNumber: sanitizeAttribute(serialNumber),
                        VerCode: sanitizeAttribute(verCode),
                        DeviceVersion: sanitizeAttribute(deviceVersion),
                        Category: sanitizeAttribute(category),
                        Organization: sanitizeAttribute(organization)
                    }
                };
                
                console.log('→ Sending provisioning request with parameters:', provisioningPayload.parameters);
                
                mqttClient.publish(
                    `$aws/provisioning-templates/${templateName}/provision/json`,
                    JSON.stringify(provisioningPayload),
                    { qos: 1 },
                    (err) => {
                        if (err) {
                            cleanup();
                            reject(new Error(`Provisioning request failed: ${err.message}`));
                        } else {
                            console.log('✓ Provisioning request sent');
                        }
                    }
                );
            } else if (topic === '$aws/certificates/create/json/rejected') {
                cleanup();
                reject(new Error(`Certificate creation rejected: ${payload.errorMessage || 'Unknown error'} (Code: ${payload.errorCode})`));
            } else if (topic === `$aws/provisioning-templates/${templateName}/provision/json/accepted`) {
                provisioningData = payload;
                console.log('✓ Device provisioned successfully');
                console.log(`  Thing Name: ${payload.thingName}`);
                
                cleanup();
                resolve({
                    success: true,
                    certificates: {
                        certificateId: certificateData.certificateId,
                        certificatePem: certificateData.certificatePem,
                        privateKey: certificateData.privateKey,
                        rootCA: rootCA
                    },
                    deviceConfiguration: provisioningData.deviceConfiguration,
                    thingName: provisioningData.thingName,
                    metadata: {
                        iotEndpoint: iotEndpoint,
                        timestamp: new Date().toISOString()
                    }
                });
            } else if (topic === `$aws/provisioning-templates/${templateName}/provision/json/rejected`) {
                cleanup();
                reject(new Error(`Provisioning rejected: ${payload.errorMessage || 'Unknown error'} (Code: ${payload.errorCode})`));
            }
        });

        mqttClient.on('error', (error) => {
            console.error('MQTT Client Error:', error);
            cleanup();
            reject(error);
        });

        mqttClient.on('offline', () => {
            console.log('MQTT Client went offline');
        });

        mqttClient.on('reconnect', () => {
            console.log('MQTT Client reconnecting...');
        });
    });
}

app.get('/api/config', (req, res) => {
    res.json({
        iotEndpoint: process.env.IOT_ENDPOINT,
        region: process.env.AWS_REGION || 'eu-north-1',
        templateName: 'pos-template-nabil',
        templateArn: 'arn:aws:iot:eu-north-1:217473543014:provisioningtemplate/pos-template-nabil'
    });
});

app.post('/api/provision', async (req, res) => {
    const { 
        serialNumber, 
        verCode, 
        deviceVersion, 
        category, 
        organization 
    } = req.body;
    
    if (!serialNumber) {
        return res.status(400).json({ 
            success: false, 
            error: 'Serial number is required' 
        });
    }

    if (!organization) {
        return res.status(400).json({ 
            success: false, 
            error: 'Organization is required' 
        });
    }

    console.log('\n=== Starting Device Provisioning ===');
    console.log(`Serial Number: ${serialNumber}`);
    console.log(`Organization: ${organization}`);
    console.log(`Category: ${category || 'N/A'}`);
    console.log(`Device Version: ${deviceVersion || 'N/A'}`);
    console.log(`Ver Code: ${verCode || 'N/A'}`);

    try {
        const result = await provisionDevice({
            serialNumber,
            verCode,
            deviceVersion,
            category,
            organization
        });

        console.log('\n=== Provisioning Completed Successfully ===\n');
        res.json(result);
    } catch (error) {
        console.error('\n=== Provisioning Failed ===');
        console.error(error.message);
        
        res.status(500).json({ 
            success: false,
            error: error.message
        });
    }
});

app.get('/api/health', (req, res) => {
    res.json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        config: {
            iotEndpoint: process.env.IOT_ENDPOINT ? 'configured' : 'not configured',
            region: process.env.AWS_REGION || 'eu-north-1',
            claimCert: claimCert ? 'loaded' : 'not loaded',
            claimKey: claimKey ? 'loaded' : 'not loaded',
            rootCA: rootCA ? 'loaded' : 'not loaded'
        }
    });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`\n✓ MQTT Provisioning Server (Simplified) running on http://localhost:${PORT}`);
    console.log(`\nConfiguration:`);
    console.log(`  Region: ${process.env.AWS_REGION || 'eu-north-1'}`);
    console.log(`  IoT Endpoint: ${process.env.IOT_ENDPOINT || 'NOT CONFIGURED'}`);
    console.log(`  Template: pos-template-nabil`);
    console.log(`  Template ARN: arn:aws:iot:eu-north-1:217473543014:provisioningtemplate/pos-template-nabil`);
    console.log('\nProvisioning Flow:');
    console.log('  1. Request certificate via $aws/certificates/create/json');
    console.log('  2. Use certificate token to provision via template');
    console.log('  3. Return device credentials and configuration');
});